// Hierarchical role grants + the anti-escalation rule. Pure logic, no I/O, so
// the server can call it on every request and tests can pin every edge.
//
// A person has one login and many grants. A grant is (role, scope), where scope
// is the whole org, a region, or a single branch. Authorization is always
// re-derived on the server from these grants, never trusted from the client.

export const GRANT_ROLES = ["super_admin", "owner", "regional_manager", "branch_manager", "supervisor", "staff", "finance", "marketing"] as const;
export type GrantRole = typeof GRANT_ROLES[number];

export type ScopeType = "org" | "region" | "branch";
export interface Scope { type: ScopeType; id: string }
export interface Grant { role: GrantRole; scope: Scope }

/** Maps every branch to the region it sits in. Org scope covers everything. */
export interface Hierarchy { branchRegion: Readonly<Record<string, string | null>> }

export const PERMISSIONS = [
  "inventory:read", "inventory:write", "expiry:read", "expiry:write",
  "branches:create", "branches:archive", "menu:push",
  "users:read", "users:write", "payroll:read", "finance:read",
  "crm:read", "crm:write", "campaigns:publish",
] as const;
export type Permission = typeof PERMISSIONS[number];

const ALL: readonly Permission[] = PERMISSIONS;
export const ROLE_PERMISSIONS: Readonly<Record<GrantRole, readonly Permission[]>> = {
  super_admin: ALL,
  owner: ALL,
  regional_manager: ["inventory:read", "inventory:write", "expiry:read", "expiry:write", "users:read", "users:write", "menu:push", "payroll:read"],
  branch_manager: ["inventory:read", "inventory:write", "expiry:read", "expiry:write", "users:read", "users:write"],
  supervisor: ["inventory:read", "inventory:write", "expiry:read"],
  staff: ["inventory:read", "expiry:read"],
  finance: ["inventory:read", "finance:read", "payroll:read"],
  // Marketing never sees payroll, P&L, inventory costs or users.
  marketing: ["crm:read", "crm:write", "campaigns:publish"],
};

/** Roles that must pass a second factor before a session is issued. */
export const MFA_ROLES: readonly GrantRole[] = ["super_admin", "owner", "finance"];
export const mfaRequiredFor = (grants: readonly Grant[]): boolean => grants.some(g => MFA_ROLES.includes(g.role));

export const isGrantRole = (value: unknown): value is GrantRole => typeof value === "string" && (GRANT_ROLES as readonly string[]).includes(value);
const sameScope = (a: Scope, b: Scope) => a.type === b.type && a.id === b.id;

/** True when `outer` includes `inner` (org > region > branch). Unknown branches are never covered. */
export function scopeCovers(outer: Scope, inner: Scope, hierarchy: Hierarchy): boolean {
  if (outer.type === "org") return inner.type === "org" ? sameScope(outer, inner) : true;
  if (sameScope(outer, inner)) return true;
  if (outer.type === "region" && inner.type === "branch") return hierarchy.branchRegion[inner.id] === outer.id;
  return false;
}

/** Permissions held at a target scope: the union over every grant covering it. */
export function permissionsAt(grants: readonly Grant[], target: Scope, hierarchy: Hierarchy): Set<Permission> {
  const held = new Set<Permission>();
  for (const grant of grants) if (scopeCovers(grant.scope, target, hierarchy)) for (const p of ROLE_PERMISSIONS[grant.role]) held.add(p);
  return held;
}
export const can = (grants: readonly Grant[], permission: Permission, target: Scope, hierarchy: Hierarchy): boolean =>
  permissionsAt(grants, target, hierarchy).has(permission);

/** Branch ids a user may touch. `"*"` means the whole org. */
export function branchScope(grants: readonly Grant[], allBranchIds: readonly string[], hierarchy: Hierarchy): string[] | "*" {
  if (grants.some(g => g.scope.type === "org")) return "*";
  return allBranchIds.filter(id => grants.some(g => scopeCovers(g.scope, { type: "branch", id }, hierarchy)));
}

export type GrantDecision = { ok: true } | { ok: false; reason: string };
/**
 * The R365 anti-escalation guardrail. An actor may grant `role` at `scope` only if:
 *  - they hold users:write at that scope,
 *  - they hold every permission the role carries at that scope (cannot hand out what they lack),
 *  - super_admin is granted only by an owner.
 */
export function canGrantRole(actor: readonly Grant[], role: GrantRole, scope: Scope, hierarchy: Hierarchy): GrantDecision {
  if (!isGrantRole(role)) return { ok: false, reason: "Unknown role." };
  if (role === "super_admin" && !actor.some(g => g.role === "owner" && g.scope.type === "org")) {
    return { ok: false, reason: "Only the owner can grant Super Admin." };
  }
  const held = permissionsAt(actor, scope, hierarchy);
  if (!held.has("users:write")) return { ok: false, reason: "You cannot manage users at this location." };
  const missing = ROLE_PERMISSIONS[role].filter(p => !held.has(p));
  if (missing.length) return { ok: false, reason: `You cannot grant permissions you do not hold (${missing[0]}).` };
  return { ok: true };
}

/** Editing a user is allowed only when the actor covers every scope that user holds, and holds users:write there. */
export function canManageUser(actor: readonly Grant[], target: readonly Grant[], hierarchy: Hierarchy): GrantDecision {
  if (!target.length) return { ok: false, reason: "That user has no assignments to manage." };
  for (const grant of target) {
    if (!can(actor, "users:write", grant.scope, hierarchy)) return { ok: false, reason: "That user works in locations you do not manage." };
    if (grant.role === "super_admin" && !actor.some(g => g.role === "owner" && g.scope.type === "org")) return { ok: false, reason: "Only the owner can change a Super Admin." };
  }
  return { ok: true };
}

/** Validate a grant list read from storage or a request body. Anything malformed is dropped, never guessed. */
export function parseGrants(value: unknown): Grant[] {
  if (!Array.isArray(value)) return [];
  const out: Grant[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object") continue;
    const { role, scope } = row as { role?: unknown; scope?: { type?: unknown; id?: unknown } };
    if (!isGrantRole(role) || !scope || typeof scope.id !== "string" || !scope.id) continue;
    if (scope.type !== "org" && scope.type !== "region" && scope.type !== "branch") continue;
    out.push({ role, scope: { type: scope.type, id: scope.id } });
  }
  return out;
}
