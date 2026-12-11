import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { apiFailure } from "@/lib/btb-api";
import { AUTH_PRIVATE_HEADERS, publicWorkspaceSession, workspaceSessionFromValue } from "@/lib/workspace-auth-server";
import { WORKSPACE_COOKIE } from "@/lib/workspace-auth-types";

export async function GET(request: Request) {
  try {
    const session = await workspaceSessionFromValue((await cookies()).get(WORKSPACE_COOKIE)?.value);
    if (!session) return NextResponse.json({ authenticated: false }, { headers: AUTH_PRIVATE_HEADERS });
    const context = publicWorkspaceSession(session);
    return NextResponse.json({ authenticated: true, profile: { id: context.userId, role: context.role, full_name: context.name,
      restaurant_name: context.tenantName, email: context.email }, locations: context.locations, locationId: context.locationId,
      permittedView: context.permittedView }, { headers: AUTH_PRIVATE_HEADERS });
  } catch (error) { return apiFailure(error, request); }
}
