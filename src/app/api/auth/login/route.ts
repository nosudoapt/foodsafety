import { NextResponse } from "next/server";
import { apiFailure, BtbApiError, readBody } from "@/lib/btb-api";
import { isEmail } from "@/lib/btb-team";
import { INVALID_LOGIN, MFA_REQUIRED } from "@/lib/workspace-auth-types";
import { enforceMfa, MFA_SETUP_COOKIE, MFA_SETUP_MAX_AGE, mfaSetupValue, mfaEnabled, workspaceMfaRequired } from "@/lib/workspace-mfa";
import { AUTH_PRIVATE_HEADERS, createWorkspaceSession, establishSupabaseBridge, loginWorkspace, requireAuthOrigin, setWorkspaceCookie } from "@/lib/workspace-auth-server";

export async function POST(request: Request) {
  try {
    requireAuthOrigin(request);
    const body = await readBody(request, 4096);
    const keys = Object.keys(body).sort().join(",");
    if ((keys !== "email,password" && keys !== "code,email,password") || typeof body.email !== "string"
      || !isEmail(body.email.trim()) || typeof body.password !== "string" || !body.password || body.password.length > 128
      || body.code !== undefined && (typeof body.code !== "string" || body.code.length > 16)) throw new BtbApiError(INVALID_LOGIN, 401);
    const principal = await loginWorkspace(body.email, body.password, request);
    if (workspaceMfaRequired(principal)) {
      if (!await mfaEnabled(principal.sub)) {
        const response = NextResponse.json({ error: MFA_REQUIRED, mfaRequired: true, mfaSetupRequired: true }, { status: 401, headers: AUTH_PRIVATE_HEADERS });
        response.cookies.set(MFA_SETUP_COOKIE, mfaSetupValue(principal.sub), { path: "/", httpOnly: true, secure: true, sameSite: "strict", maxAge: MFA_SETUP_MAX_AGE });
        return response;
      }
    }
    // The server verifies the authenticator or one-time recovery code before
    // issuing the workspace session.
    await enforceMfa(principal.sub, body.code);
    const claims = await createWorkspaceSession(principal);
    // One sign-in, two outcomes: the durable workspace session authorizes this
    // app, and the provider cookie keeps the existing RLS pages working.
    if (principal.principalType === "supabase") await establishSupabaseBridge(body.email.trim(), body.password);
    const response = NextResponse.json({ authenticated: true, permittedView: claims.permittedView }, { headers: AUTH_PRIVATE_HEADERS });
    await setWorkspaceCookie(response, claims);
    return response;
  } catch (error) {
    if (error instanceof BtbApiError && error.status === 429) {
      const response = await apiFailure(error, request);
      response.headers.set("Retry-After", "900");
      return response;
    }
    const response = await apiFailure(error, request);
    if (error instanceof BtbApiError && error.status === 401 && error.message === MFA_REQUIRED) {
      // Tell the form to show the code step instead of an error.
      return NextResponse.json({ error: MFA_REQUIRED, mfaRequired: true }, { status: 401, headers: AUTH_PRIVATE_HEADERS });
    }
    return response;
  }
}
