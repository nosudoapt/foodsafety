import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { apiFailure, BtbApiError, readBody } from "@/lib/btb-api";
import { AUTH_PRIVATE_HEADERS, loadWorkspaceContext, requireAuthOrigin, workspaceSessionFromValue } from "@/lib/workspace-auth-server";
import { WORKSPACE_COOKIE } from "@/lib/workspace-auth-types";
import { beginMfaEnrollment, confirmMfaEnrollment, MFA_SETUP_COOKIE, mfaEnabled, principalFromMfaSetup, workspaceMfaRequired } from "@/lib/workspace-mfa";

export async function GET(request: Request) {
  try {
    const jar = await cookies();
    const setupPrincipal = principalFromMfaSetup(jar.get(MFA_SETUP_COOKIE)?.value);
    const session = setupPrincipal ? null : await workspaceSessionFromValue(jar.get(WORKSPACE_COOKIE)?.value);
    const principalId = setupPrincipal ?? session?.claims.sub;
    if (!principalId) throw new BtbApiError("Please sign in to continue.", 401);
    const context = await loadWorkspaceContext(principalId);
    if (!context || !workspaceMfaRequired(context)) throw new BtbApiError("This account cannot manage administrator security.", 403);
    return NextResponse.json({ required: true, enabled: await mfaEnabled(principalId), setup: !!setupPrincipal }, { headers: AUTH_PRIVATE_HEADERS });
  } catch (error) { return apiFailure(error, request); }
}

export async function POST(request: Request) {
  try {
    requireAuthOrigin(request);
    const body = await readBody(request, 2048);
    if (Object.keys(body).sort().join(",") !== "action" && Object.keys(body).sort().join(",") !== "action,code") throw new BtbApiError("Invalid request.", 400);
    const jar = await cookies();
    const setupPrincipal = principalFromMfaSetup(jar.get(MFA_SETUP_COOKIE)?.value);
    const session = setupPrincipal ? null : await workspaceSessionFromValue(jar.get(WORKSPACE_COOKIE)?.value);
    const principalId = setupPrincipal ?? session?.claims.sub;
    if (!principalId) throw new BtbApiError("Please sign in to continue.", 401);
    const context = await loadWorkspaceContext(principalId);
    if (!context || !workspaceMfaRequired(context)) throw new BtbApiError("This account cannot manage administrator security.", 403);
    if (body.action === "begin" && (setupPrincipal || session)) {
      const enrollment = await beginMfaEnrollment(principalId, context.email);
      return NextResponse.json(enrollment, { headers: AUTH_PRIVATE_HEADERS });
    }
    if (body.action === "confirm" && (setupPrincipal || session)) {
      const recoveryCodes = await confirmMfaEnrollment(principalId, body.code);
      const response = NextResponse.json({ enabled: true, recoveryCodes }, { headers: AUTH_PRIVATE_HEADERS });
      if (setupPrincipal) response.cookies.set(MFA_SETUP_COOKIE, "", { path: "/", maxAge: 0, httpOnly: true, secure: true, sameSite: "strict" });
      return response;
    }
    throw new BtbApiError("Choose a valid security action.", 400);
  } catch (error) { return apiFailure(error, request); }
}
