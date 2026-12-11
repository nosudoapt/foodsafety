// Expiry Radar: every expiring thing, bucketed by urgency, with an owner.
// Pure so the nightly job, the dashboard and the tests share one definition.

export const RADAR_CATEGORIES = ["food", "vendor_contract", "staff_cert", "software", "legal"] as const;
export type RadarCategory = typeof RADAR_CATEGORIES[number];
export const RADAR_BUCKETS = ["red", "orange", "yellow", "green"] as const;
export type RadarBucket = typeof RADAR_BUCKETS[number];

export interface RadarItem {
  id: string;
  category: RadarCategory;
  label: string;
  /** ISO date (YYYY-MM-DD). Items without one are reported as `unscheduled`, never silently green. */
  expiresOn: string | null;
  /** Who is responsible. Null means unassigned, which the radar surfaces explicitly. */
  ownerId: string | null;
  locationId: string | null;
  /** Expired items of this kind block the branch (for example a health permit). */
  blocksOperations?: boolean;
}
export interface RadarRow extends RadarItem { bucket: RadarBucket; daysLeft: number }

export const BUCKET_LABEL: Record<RadarBucket, string> = {
  red: "Expired — act now", orange: "Within 7 days", yellow: "Within 30 days", green: "Healthy",
};

const DAY = 86_400_000;
/** Date-only compliance records are effective through their expiry date; soft lock begins 24 hours later. */
export function expiredMoreThan24Hours(expiresOn: string, now = Date.now()): boolean {
  if (daysLeft(expiresOn, now) === null) return false;
  return now >= Date.parse(`${expiresOn}T00:00:00Z`) + 2 * DAY;
}

export function softLockedLocations(items: readonly RadarItem[], now = Date.now()): string[] {
  return [...new Set(items.filter(item => !!item.locationId && !!item.expiresOn && expiredMoreThan24Hours(item.expiresOn, now))
    .map(item => item.locationId!))].sort();
}

/** Whole days from `now` to the ISO date, both read as UTC midnight so DST and timezones never shift a bucket. */
export function daysLeft(expiresOn: string, now = Date.now()): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresOn)) return null;
  const target = Date.parse(`${expiresOn}T00:00:00Z`);
  if (Number.isNaN(target)) return null;
  const today = Math.floor(now / DAY) * DAY;
  return Math.round((target - today) / DAY);
}
export function bucketFor(days: number): RadarBucket {
  if (days < 0) return "red";
  if (days <= 7) return "orange";
  if (days <= 30) return "yellow";
  return "green";
}

export interface RadarReport {
  rows: RadarRow[];
  counts: Record<RadarBucket, number>;
  unscheduled: RadarItem[];
  unassigned: RadarRow[];
  /** Locations that currently hold an expired blocking item. */
  lockedLocations: string[];
}

export function buildRadar(items: readonly RadarItem[], now = Date.now()): RadarReport {
  const rows: RadarRow[] = [];
  const unscheduled: RadarItem[] = [];
  for (const item of items) {
    const days = item.expiresOn ? daysLeft(item.expiresOn, now) : null;
    if (days === null) { unscheduled.push(item); continue; }
    rows.push({ ...item, daysLeft: days, bucket: bucketFor(days) });
  }
  rows.sort((a, b) => a.daysLeft - b.daysLeft || a.label.localeCompare(b.label));
  const counts: Record<RadarBucket, number> = { red: 0, orange: 0, yellow: 0, green: 0 };
  for (const row of rows) counts[row.bucket]++;
  const locked = new Set<string>();
  for (const row of rows) if (row.bucket === "red" && row.blocksOperations && row.locationId) locked.add(row.locationId);
  return { rows, counts, unscheduled, unassigned: rows.filter(r => r.bucket !== "green" && !r.ownerId), lockedLocations: [...locked].sort() };
}

/** Group a report's attention items (anything not green) by the person responsible. */
export function attentionByOwner(report: RadarReport): Map<string | null, RadarRow[]> {
  const out = new Map<string | null, RadarRow[]>();
  for (const row of report.rows) {
    if (row.bucket === "green") continue;
    const list = out.get(row.ownerId) ?? [];
    list.push(row);
    out.set(row.ownerId, list);
  }
  return out;
}
