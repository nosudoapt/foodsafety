import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { BtbApiError } from "./api-errors";
import { serviceDb } from "./supabase-server";
import { decryptSecret, encryptSecret } from "./vault-crypto";
import { newTotpSecret, otpauthUri, verifyTotp } from "./totp";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { workspaceSigningKey } from "./workspace-auth-server";

import { MFA_REQUIRED } from "./workspace-auth-types";

export const MFA_INVALID = "That code is not valid. Check your authenticator app and try again.";
const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;

interface MfaRow { enabled: boolean; secret_enc: string; last_counter: number; failed_attempts: number; locked_until: string | null }
export const MFA_SETUP_COOKIE = "workspace_mfa_setup";
export const MFA_SETUP_MAX_AGE = 5 * 60;
export const workspaceMfaRequired = (principal: { principalType: string; role: string }): boolean =>
  principal.principalType === "console" || ["owner", "finance", "corporate", "admin"].includes(principal.role);

export function mfaSetupValue(principalId: string, now = Date.now()): string {
  const expires = Math.floor(now / 1000) + MFA_SETUP_MAX_AGE;
  const payload = `${principalId}.${expires}`;
  const signature = createHmac("sha256", workspaceSigningKey()).update(`mfa-setup:${payload}`).digest("base64url");
  return `${payload}.${signature}`;
}

export function principalFromMfaSetup(value: string | undefined, now = Date.now()): string | null {
  if (!value || value.length > 256) return null;
  const [principalId, expiresText, signature, extra] = value.split(".");
  if (extra || !/^[0-9a-f-]{36}$/i.test(principalId ?? "") || !/^\d+$/.test(expiresText ?? "") || !signature) return null;
  const expires = Number(expiresText);
  if (!Number.isSafeInteger(expires) || expires <= Math.floor(now / 1000)) return null;
  const expected = createHmac("sha256", workspaceSigningKey()).update(`mfa-setup:${principalId}.${expires}`).digest();
  const supplied = Buffer.from(signature, "base64url");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected) ? principalId : null;
}

const recoveryHash = (principalId: string, code: string) => createHmac("sha256", workspaceSigningKey()).update(`mfa-recovery:${principalId}:${code}`).digest("hex");

/** PostgREST / Postgres report a missing relation as one of these. Only then is "no MFA yet" safe. */
const tableMissing = (error: { code?: string; message?: string }): boolean =>
  error.code === "42P01" || error.code === "PGRST205" || /workspace_mfa/.test(error.message ?? "") && /does not exist|schema cache/i.test(error.message ?? "");

async function readMfa(principalId: string, db: SupabaseClient): Promise<MfaRow | null> {
  const result = await db.from("workspace_mfa").select("enabled,secret_enc,last_counter,failed_attempts,locked_until").eq("principal_id", principalId).maybeSingle();
  if (result.error) {
    // Before the migration is applied nobody can be enrolled, so login must keep working.
    if (tableMissing(result.error)) return null;
    throw new BtbApiError("Authentication could not be verified. Please retry.", 503, result.error);
  }
  return (result.data as MfaRow | null) ?? null;
}

export async function mfaEnabled(principalId: string, db = serviceDb()): Promise<boolean> {
  return (await readMfa(principalId, db))?.enabled === true;
}

/**
 * Second step of sign-in. Returns normally when no second factor is needed or the
 * code is valid; throws 401 with a distinct message when a code is required/wrong.
 * Wrong codes are counted and lock the factor, because the password step has already
 * cleared the password rate limiter by the time this runs.
 */
export async function enforceMfa(principalId: string, code: unknown, db = serviceDb()): Promise<void> {
  const row = await readMfa(principalId, db);
  if (!row?.enabled) return;
  if (row.locked_until && Date.parse(row.locked_until) > Date.now()) throw new BtbApiError("Too many attempts. Wait a few minutes, then try again.", 429);
  if (typeof code !== "string" || !code.trim()) throw new BtbApiError(MFA_REQUIRED, 401);
  const normalized = code.trim();
  if (!/^\d{6}$/.test(normalized)) {
    if (!/^[A-Za-z0-9_-]{16}$/.test(normalized)) throw new BtbApiError(MFA_INVALID, 401);
    const used = await db.from("workspace_mfa_recovery_codes").delete().eq("principal_id", principalId).eq("code_hash", recoveryHash(principalId, normalized)).select("code_hash");
    if (used.error) throw new BtbApiError("Authentication could not be verified. Please retry.", 503, used.error);
    if (used.data?.length) return;
    throw new BtbApiError(MFA_INVALID, 401);
  }
  const counter = verifyTotp(decryptSecret(row.secret_enc), normalized, Date.now(), 1, Number(row.last_counter));
  if (counter === null) {
    const failures = row.failed_attempts + 1;
    const lock = failures >= MAX_FAILURES ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : null;
    await db.from("workspace_mfa").update({ failed_attempts: lock ? 0 : failures, locked_until: lock }).eq("principal_id", principalId);
    throw new BtbApiError(lock ? "Too many attempts. Wait a few minutes, then try again." : MFA_INVALID, lock ? 429 : 401);
  }
  // The counter guard in the WHERE clause makes replay a no-op even under a race.
  const claimed = await db.from("workspace_mfa").update({ last_counter: counter, failed_attempts: 0, locked_until: null })
    .eq("principal_id", principalId).lt("last_counter", counter).select("principal_id");
  if (claimed.error) throw new BtbApiError("Authentication could not be verified. Please retry.", 503, claimed.error);
  if (!claimed.data?.length) throw new BtbApiError(MFA_INVALID, 401);
}

/** Start (or restart) enrollment. The factor stays disabled until a code from it is confirmed. */
export async function beginMfaEnrollment(principalId: string, email: string, db = serviceDb()): Promise<{ secret: string; uri: string }> {
  if (await mfaEnabled(principalId, db)) throw new BtbApiError("Two-step verification is already on. Turn it off first to set it up again.", 409);
  const secret = newTotpSecret();
  const saved = await db.from("workspace_mfa").upsert({ principal_id: principalId, secret_enc: encryptSecret(secret), enabled: false, last_counter: -1, failed_attempts: 0, locked_until: null }, { onConflict: "principal_id" });
  if (saved.error) throw new BtbApiError("Two-step verification is not available yet.", 503, saved.error);
  return { secret, uri: otpauthUri(secret, email, "FoodSafe") };
}

export async function confirmMfaEnrollment(principalId: string, code: unknown, db = serviceDb()): Promise<string[]> {
  const row = await readMfa(principalId, db);
  if (!row || row.enabled) throw new BtbApiError("Start setup first.", 409);
  if (typeof code !== "string") throw new BtbApiError(MFA_INVALID, 400);
  const counter = verifyTotp(decryptSecret(row.secret_enc), code.trim(), Date.now(), 1, -1);
  if (counter === null) throw new BtbApiError(MFA_INVALID, 400);
  const done = await db.from("workspace_mfa").update({ enabled: true, enabled_at: new Date().toISOString(), last_counter: counter, failed_attempts: 0 })
    .eq("principal_id", principalId).eq("enabled", false).select("principal_id");
  if (done.error || !done.data?.length) throw new BtbApiError("Two-step verification could not be turned on.", 503, done.error);
  const recoveryCodes = Array.from({ length: 10 }, () => randomBytes(12).toString("base64url"));
  const saved = await db.from("workspace_mfa_recovery_codes").insert(recoveryCodes.map(value => ({ principal_id: principalId, code_hash: recoveryHash(principalId, value) })));
  if (saved.error) {
    await db.from("workspace_mfa").delete().eq("principal_id", principalId);
    throw new BtbApiError("Recovery codes could not be saved; two-step verification was rolled back.", 503, saved.error);
  }
  return recoveryCodes;
}

/** Turning it off needs a valid current code, so a stolen session alone cannot remove the factor. */
export async function disableMfa(principalId: string, code: unknown, db = serviceDb()): Promise<void> {
  await enforceMfa(principalId, code, db);
  const removed = await db.from("workspace_mfa").delete().eq("principal_id", principalId);
  if (removed.error) throw new BtbApiError("Two-step verification could not be turned off.", 503, removed.error);
}
