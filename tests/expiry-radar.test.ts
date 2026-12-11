import { test } from "node:test";
import assert from "node:assert/strict";
import { attentionByOwner, bucketFor, buildRadar, daysLeft, expiredMoreThan24Hours, softLockedLocations, type RadarItem } from "../src/lib/expiry-radar";

const NOW = Date.parse("2026-12-11T15:30:00Z");
const item = (id: string, expiresOn: string | null, extra: Partial<RadarItem> = {}): RadarItem =>
  ({ id, category: "legal", label: id, expiresOn, ownerId: "u1", locationId: "delhi", ...extra });

test("bucket boundaries", () => {
  assert.equal(bucketFor(-1), "red");
  assert.equal(bucketFor(0), "orange");
  assert.equal(bucketFor(7), "orange");
  assert.equal(bucketFor(8), "yellow");
  assert.equal(bucketFor(30), "yellow");
  assert.equal(bucketFor(31), "green");
});

test("days are whole UTC days regardless of time of day", () => {
  assert.equal(daysLeft("2026-12-11", NOW), 0);
  assert.equal(daysLeft("2026-12-10", NOW), -1);
  assert.equal(daysLeft("2026-12-18", NOW), 7);
  assert.equal(daysLeft("2026-12-11", Date.parse("2026-12-11T00:00:00Z")), 0);
  assert.equal(daysLeft("2026-12-11", Date.parse("2026-12-11T23:59:59Z")), 0);
  assert.equal(daysLeft("11/12/2026", NOW), null);
  assert.equal(daysLeft("2026-13-45", NOW), null);
});

test("report counts, sorts, and never hides missing dates or owners", () => {
  const report = buildRadar([
    item("fine", "2027-06-01"), item("soon", "2026-12-15"), item("late", "2026-12-01"),
    item("nodate", null), item("orphan", "2026-12-20", { ownerId: null }), item("bad", "garbage"),
  ], NOW);
  assert.deepEqual(report.rows.map(r => r.id), ["late", "soon", "orphan", "fine"]);
  assert.deepEqual(report.counts, { red: 1, orange: 1, yellow: 1, green: 1 });
  assert.deepEqual(report.unscheduled.map(i => i.id).sort(), ["bad", "nodate"]);
  assert.deepEqual(report.unassigned.map(r => r.id), ["orphan"]);
});

test("expired blocking items lock their branch; non-blocking and healthy ones do not", () => {
  const report = buildRadar([
    item("permit", "2026-12-01", { blocksOperations: true, locationId: "delhi" }),
    item("permit2", "2026-12-02", { blocksOperations: true, locationId: "delhi" }),
    item("lease", "2026-12-01", { locationId: "mumbai" }),
    item("ok", "2030-01-01", { blocksOperations: true, locationId: "noida" }),
    item("nowhere", "2026-12-01", { blocksOperations: true, locationId: null }),
  ], NOW);
  assert.deepEqual(report.lockedLocations, ["delhi"]);
});

test("expiry soft lock starts 24 hours after the expiry date ends", () => {
  assert.equal(expiredMoreThan24Hours("2026-12-10", Date.parse("2026-12-11T23:59:59Z")), false);
  assert.equal(expiredMoreThan24Hours("2026-12-10", Date.parse("2026-12-12T00:00:00Z")), true);
  assert.deepEqual(softLockedLocations([
    item("old", "2026-12-10", { locationId: "branch-a" }),
    item("new", "2026-12-11", { locationId: "branch-b" }),
  ], Date.parse("2026-12-12T00:00:00Z")), ["branch-a"]);
});

test("attention groups by responsible person and skips healthy items", () => {
  const report = buildRadar([item("a", "2026-12-12", { ownerId: "u1" }), item("b", "2026-12-12", { ownerId: "u2" }), item("c", "2026-12-12", { ownerId: null }), item("d", "2030-01-01")], NOW);
  const grouped = attentionByOwner(report);
  assert.deepEqual([...grouped.keys()].sort(), [null, "u1", "u2"] as never);
  assert.equal(grouped.get("u1")?.length, 1);
});
