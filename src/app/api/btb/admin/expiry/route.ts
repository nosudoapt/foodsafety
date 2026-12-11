import { btbAdminRoute } from "@/lib/btb-admin-api";
import { buildRadar, softLockedLocations, type RadarCategory, type RadarItem } from "@/lib/expiry-radar";

const categoryFor = (type: string): RadarCategory => {
  const value = type.toLowerCase();
  if (/food|inventory|product|batch/.test(value)) return "food";
  if (/vendor|contract|supplier/.test(value)) return "vendor_contract";
  if (/staff|license|licence|certif/.test(value)) return "staff_cert";
  if (/software|pos|system/.test(value)) return "software";
  return "legal";
};

export const GET = btbAdminRoute(async ({ db, session }) => {
  const locations = session.principal.locations;
  const items: (RadarItem & { ownerName?: string; locationName: string })[] = [];
  for (const location of locations) {
    const [documents, licences] = await Promise.all([
      db.from("compliance_documents").select("id,name,doc_type,expiry_date,location_id,employee_id").eq("location_id", location.id),
      db.from("btb_staff_licences").select("id,staff_name,license_type,expiry_date,location_id,employee_id").eq("location_id", location.id),
    ]);
    if (documents.error) throw documents.error;
    if (licences.error) throw licences.error;
    for (const row of documents.data ?? []) items.push({
      id: `document:${row.id}`, category: categoryFor(row.doc_type), label: row.name, expiresOn: row.expiry_date,
      ownerId: row.employee_id, ownerName: undefined, locationId: location.id, locationName: location.name,
      blocksOperations: true,
    });
    for (const row of licences.data ?? []) items.push({
      id: `staff:${row.id}`, category: "staff_cert", label: `${row.staff_name} — ${row.license_type}`,
      expiresOn: row.expiry_date, ownerId: row.employee_id, ownerName: row.staff_name,
      locationId: location.id, locationName: location.name,
    });
  }
  const report = buildRadar(items);
  return { ...report, rows: report.rows.map(row => ({ ...row, locationName: items.find(item => item.id === row.id)?.locationName ?? "" })),
    unscheduled: report.unscheduled.map(item => ({ ...item, locationName: items.find(row => row.id === item.id)?.locationName ?? "" })),
    softLockedLocations: softLockedLocations(items), locations: locations.map(({ id, name }) => ({ id, name })) };
});
