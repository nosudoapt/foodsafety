"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock3, RefreshCw, ShieldAlert } from "lucide-react";
import { fetchJson } from "@/lib/fetch-json";
import { BUCKET_LABEL, type RadarBucket, type RadarItem, type RadarReport } from "@/lib/expiry-radar";

type Row = RadarReport["rows"][number] & { locationName: string; ownerName?: string };
type Data = Omit<RadarReport, "rows" | "unscheduled"> & {
  rows: Row[];
  unscheduled: (RadarItem & { locationName: string })[];
  softLockedLocations: string[];
  locations: { id: string; name: string }[];
};
const buckets: RadarBucket[] = ["red", "orange", "yellow", "green"];

export default function ExpiryRadar() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  async function load() {
    setLoading(true); setError("");
    try { setData(await fetchJson<Data>("/api/btb/admin/expiry")); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Expiry records could not be loaded."); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);

  const locationName = (id: string) => data?.locations.find(location => location.id === id)?.name ?? id;
  return <div className="btb-console__stack">
    <div className="btb-console__sectionhead"><div><p className="btb-console__eyebrow">Compliance & ownership</p><h2>Expiry Radar</h2><p className="btb-console__hint">See upcoming renewals by urgency across your locations. POS access is never locked by this dashboard.</p></div><button className="ui-button ui-button--ghost" onClick={() => void load()} disabled={loading}><RefreshCw size={16} aria-hidden="true" />{loading ? "Refreshing…" : "Refresh"}</button></div>
    {error && <div className="ui-notice ui-notice--error" role="alert">{error}</div>}
    {data && <>
      {data.counts.red > 0 && <div className="ui-notice ui-notice--error" role="alert"><AlertTriangle size={18} aria-hidden="true" /><strong>{data.counts.red} expired item{data.counts.red === 1 ? "" : "s"}</strong> — action needed now.</div>}
      {data.softLockedLocations.length > 0 && <div className="ui-notice ui-notice--error" role="alert"><ShieldAlert size={18} aria-hidden="true" /><strong>Soft lock active for new purchase entries:</strong> {data.softLockedLocations.map(locationName).join(", ")}. Resolve the expired record to reopen purchasing. POS access remains available.</div>}
      {data.counts.red > 0 && data.softLockedLocations.length === 0 && <div className="ui-notice"><Clock3 size={18} aria-hidden="true" />Expired items have a 24-hour grace period before the purchasing soft lock.</div>}
      <div className="btb-console__metrics">{buckets.map(bucket => <article className="btb-console__metric" key={bucket} data-bucket={bucket}><div className="btb-console__metric-head">{bucket === "green" ? <CheckCircle2 size={17} /> : bucket === "red" ? <AlertTriangle size={17} /> : <Clock3 size={17} />}{BUCKET_LABEL[bucket]}</div><strong>{data.counts[bucket]}</strong></article>)}</div>
      <section className="btb-console__stack"><div className="btb-console__sectionhead"><div><h2>Needs attention</h2><p className="btb-console__hint">Sorted by the nearest expiry date.</p></div></div>
        {data.rows.filter(row => row.bucket !== "green").length ? <div className="btb-console__scroll" tabIndex={0}><table className="btb-console__health"><thead><tr><th scope="col">Record</th><th scope="col">Location</th><th scope="col">Expires</th><th scope="col">Status</th><th scope="col">Responsible</th></tr></thead><tbody>{data.rows.filter(row => row.bucket !== "green").map(row => <tr key={row.id}><th scope="row">{row.label}</th><td>{row.locationName}</td><td>{row.expiresOn}</td><td>{row.daysLeft < 0 ? `Expired ${Math.abs(row.daysLeft)} day${Math.abs(row.daysLeft) === 1 ? "" : "s"} ago` : `${row.daysLeft} days`}</td><td>{row.ownerName || (row.ownerId ? "Assigned" : "Unassigned")}</td></tr>)}</tbody></table></div> : <div className="btb-console__panel"><CheckCircle2 size={24} /><h2>Nothing needs attention</h2><p>Records due within 30 days will appear here.</p></div>}
      </section>
      {data.unscheduled.length > 0 && <section className="btb-console__panel"><h2>Missing expiry dates</h2><p>These records are not counted as healthy until an expiry date is entered.</p><ul>{data.unscheduled.map(item => <li key={item.id}>{item.label} · {item.locationName}</li>)}</ul></section>}
      {data.unassigned.length > 0 && <p className="btb-console__hint">{data.unassigned.length} attention item{data.unassigned.length === 1 ? "" : "s"} have no named responsible person.</p>}
    </>}
  </div>;
}
