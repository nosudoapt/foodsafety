import { test } from "node:test";
import assert from "node:assert/strict";
import { can, canGrantRole, canManageUser, branchScope, mfaRequiredFor, parseGrants, scopeCovers, type Grant, type Hierarchy } from "../src/lib/auth-grants";

const H: Hierarchy = { branchRegion: { delhi: "north", mumbai: "south", noida: "north", orphan: null } };
const owner: Grant[] = [{ role: "owner", scope: { type: "org", id: "org" } }];
const delhiMgr: Grant[] = [{ role: "branch_manager", scope: { type: "branch", id: "delhi" } }];
const northRm: Grant[] = [{ role: "regional_manager", scope: { type: "region", id: "north" } }];

test("scope hierarchy: org covers all, region covers its branches only", () => {
  assert.ok(scopeCovers({ type: "org", id: "org" }, { type: "branch", id: "mumbai" }, H));
  assert.ok(scopeCovers({ type: "region", id: "north" }, { type: "branch", id: "noida" }, H));
  assert.ok(!scopeCovers({ type: "region", id: "north" }, { type: "branch", id: "mumbai" }, H));
  assert.ok(!scopeCovers({ type: "branch", id: "delhi" }, { type: "branch", id: "noida" }, H));
  assert.ok(!scopeCovers({ type: "region", id: "north" }, { type: "branch", id: "unknown" }, H));
  assert.ok(!scopeCovers({ type: "branch", id: "delhi" }, { type: "region", id: "north" }, H));
});

test("a Delhi manager cannot reach Mumbai", () => {
  assert.ok(can(delhiMgr, "inventory:read", { type: "branch", id: "delhi" }, H));
  assert.ok(!can(delhiMgr, "inventory:read", { type: "branch", id: "mumbai" }, H));
  assert.deepEqual(branchScope(delhiMgr, ["delhi", "mumbai", "noida"], H), ["delhi"]);
  assert.deepEqual(branchScope(northRm, ["delhi", "mumbai", "noida"], H), ["delhi", "noida"]);
  assert.equal(branchScope(owner, ["delhi"], H), "*");
});

test("marketing never sees payroll, finance or inventory", () => {
  const mkt: Grant[] = [{ role: "marketing", scope: { type: "org", id: "org" } }];
  for (const p of ["payroll:read", "finance:read", "inventory:read", "users:read"] as const) assert.ok(!can(mkt, p, { type: "branch", id: "delhi" }, H), p);
  assert.ok(can(mkt, "campaigns:publish", { type: "branch", id: "delhi" }, H));
});

test("anti-escalation: only the owner grants super admin", () => {
  const existingAdmin: Grant[] = [{ role: "super_admin", scope: { type: "org", id: "org" } }];
  assert.ok(canGrantRole(owner, "super_admin", { type: "org", id: "org" }, H).ok);
  assert.ok(!canGrantRole(existingAdmin, "super_admin", { type: "org", id: "org" }, H).ok);
  assert.ok(!canGrantRole(delhiMgr, "super_admin", { type: "branch", id: "delhi" }, H).ok);
  assert.ok(!canGrantRole(northRm, "super_admin", { type: "region", id: "north" }, H).ok);
});

test("anti-escalation: cannot grant permissions you do not hold, or outside your scope", () => {
  assert.ok(canGrantRole(delhiMgr, "staff", { type: "branch", id: "delhi" }, H).ok);
  assert.ok(!canGrantRole(delhiMgr, "staff", { type: "branch", id: "mumbai" }, H).ok);
  const finance = canGrantRole(delhiMgr, "finance", { type: "branch", id: "delhi" }, H);
  assert.ok(!finance.ok);
  assert.ok(!canGrantRole(delhiMgr, "marketing", { type: "branch", id: "delhi" }, H).ok);
  assert.ok(!canGrantRole(delhiMgr, "nonsense" as never, { type: "branch", id: "delhi" }, H).ok);
  const staff: Grant[] = [{ role: "staff", scope: { type: "branch", id: "delhi" } }];
  assert.ok(!canGrantRole(staff, "staff", { type: "branch", id: "delhi" }, H).ok);
});

test("a manager can only manage users who stay inside their locations", () => {
  const delhiStaff: Grant[] = [{ role: "staff", scope: { type: "branch", id: "delhi" } }];
  const both: Grant[] = [...delhiStaff, { role: "staff", scope: { type: "branch", id: "mumbai" } }];
  assert.ok(canManageUser(delhiMgr, delhiStaff, H).ok);
  assert.ok(!canManageUser(delhiMgr, both, H).ok);
  assert.ok(!canManageUser(delhiMgr, [], H).ok);
  assert.ok(!canManageUser(northRm, [{ role: "super_admin", scope: { type: "branch", id: "delhi" } }], H).ok);
});

test("MFA is required for owner, super admin and finance only", () => {
  assert.ok(mfaRequiredFor(owner));
  assert.ok(mfaRequiredFor([{ role: "finance", scope: { type: "org", id: "o" } }]));
  assert.ok(!mfaRequiredFor(delhiMgr));
});

test("parseGrants drops malformed rows instead of guessing", () => {
  const parsed = parseGrants([{ role: "owner", scope: { type: "org", id: "o" } }, { role: "root", scope: { type: "org", id: "o" } }, { role: "staff", scope: { type: "galaxy", id: "x" } }, { role: "staff", scope: { type: "branch", id: "" } }, null, "x"]);
  assert.equal(parsed.length, 1);
  assert.deepEqual(parseGrants("nope"), []);
});
