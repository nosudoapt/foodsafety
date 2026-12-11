import { btbRequestLocation, btbRoute, BtbApiError, dbError, readBody } from "@/lib/btb-api";
import { withLocation } from "@/lib/btb-location-context";
import { parSetIsCurrent, parWeekStart } from "@/lib/btb-prep";
import { canViewEditLog, diffSheet, recordEdits } from "@/lib/btb-edit-log";
import { BTB_RESTAURANT, attributionName, btbToday, isIsoDate, isUuid, isVersion } from "@/lib/btb-team";
import { validOrderLines } from "@/lib/btb-operations";
import { BROOKS_ORDER_GUIDE } from "@/lib/brooks-order-guide";
import { expiredMoreThan24Hours } from "@/lib/expiry-radar";

const COLUMNS = "id,order_date,lines,version,saved_by_name,saved_at";
export const GET = btbRoute("order_sheet", false, async (context, request) => {
  const { db, identity } = context;
  const location = await btbRequestLocation(context, request);
  const params = new URL(request.url).searchParams;
  const date = params.get("date");
  const before = params.get("before");
  const revisions = params.get("revisions");
  if (revisions) {
    if (!isUuid(revisions)) throw new BtbApiError("Choose a saved order.");
    const offset = Number(params.get("offset") ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100_000) throw new BtbApiError("Choose a valid history page.");
    // The sheet must belong to this branch before its history is exposed; a
    // guessed id from another branch is refused rather than silently empty.
    const sheet = await withLocation(db.from("btb_order_sheets").select("id")
      .eq("id", revisions).eq("restaurant_name", BTB_RESTAURANT), location).maybeSingle();
    dbError(sheet.error, "Order revisions could not be loaded.");
    if (!sheet.data) throw new BtbApiError("That order is not in this branch.", 404);
    const result = await db.from("btb_order_revisions").select("id,sheet_id,order_date,lines,version,saved_by_name,saved_at").eq("sheet_id", revisions).order("version", { ascending: false }).range(offset, offset + 29);
    dbError(result.error, "Order revisions could not be loaded.");
    return { revisions: result.data ?? [], hasMore: result.data?.length === 30 };
  }
  if (date && !isIsoDate(date) || before && !isIsoDate(before)) throw new BtbApiError("Choose a valid order date.");
  let query = withLocation(db.from("btb_order_sheets").select(COLUMNS).eq("restaurant_name", BTB_RESTAURANT), location);
  if (date) query = query.eq("order_date", date);
  if (before) query = query.lt("order_date", before);
  const result = await query.order("order_date", { ascending: false }).limit(date ? 1 : 30);
  dbError(result.error, "Orders could not be loaded. Please retry.");
  const week = parWeekStart(btbToday());
  let parSet = false;
  if (location) {
    const mark = await db.from("btb_par_weeks").select("set_at")
      .eq("location_id", location.id).eq("area", "order").eq("week_start", week).maybeSingle();
    dbError(mark.error, "The order PAR status could not be checked.");
    parSet = parSetIsCurrent(mark.data?.set_at as string | undefined);
  }
  return { orders: result.data ?? [], hasMore: !date && result.data?.length === 30, weekStart: week, parSet,
    canManagePar: ["manager", "supervisor", "owner", "corporate"].includes(identity.role),
    canViewEditLog: canViewEditLog(identity.role) };
}, { allowLocationWorkspace: true });

export const POST = btbRoute("order_sheet", true, async (context, request) => {
  const { db, identity } = context;
  const location = await btbRequestLocation(context, request);
  const body = await readBody(request);
  // The PAR chip: confirm this week's order PARs without touching a saved sheet.
  if (body.action === "par-set") {
    if (!["manager", "supervisor", "owner", "corporate"].includes(identity.role)) throw new BtbApiError("A manager or owner confirms the order PARs.", 403);
    if (!location) throw new BtbApiError("Open your branch workspace to confirm the order PARs.", 400);
    const week = parWeekStart(btbToday());
    const marked = await db.from("btb_par_weeks").upsert({
      location_id: location.id, area: "order", week_start: week,
      set_by: identity.employeeId, set_by_name: identity.name, set_at: new Date().toISOString(),
    }, { onConflict: "location_id,area,week_start" });
    dbError(marked.error, "The PAR confirmation could not be saved. Please retry.");
    return { ok: true, weekStart: week, parSet: true };
  }
  if (!isIsoDate(body.date) || body.date > btbToday() || !isVersion(body.version) || !validOrderLines(body.lines)) throw new BtbApiError("Check the order date and enter non-negative PAR and on-hand quantities.");
  const catalog = new Set(BROOKS_ORDER_GUIDE.flatMap((category) => category.items.map((item) => item.name)));
  if (body.lines.some((line) => !catalog.has(line.item_name))) {
    const existing = await withLocation(db.from("btb_order_sheets").select("lines")
      .eq("restaurant_name", BTB_RESTAURANT).eq("order_date", body.date), location).maybeSingle();
    dbError(existing.error, "The archived items in this order could not be verified.");
    const archived = new Set(validOrderLines(existing.data?.lines) ? existing.data.lines.map((line) => line.item_name) : []);
    if (body.lines.some((line) => !catalog.has(line.item_name) && !archived.has(line.item_name))) throw new BtbApiError("One of the items is no longer in this order guide. Reload the guide first.");
  }
  const lines = body.lines.map(({ item_name, par, on_hand }) => ({ item_name, par, on_hand }));
  const previous = await withLocation(db.from("btb_order_sheets").select("lines")
    .eq("restaurant_name", BTB_RESTAURANT).eq("order_date", body.date), location).maybeSingle();
  dbError(previous.error, "The saved order could not be read before saving.");
  // Let a team finish an existing order sheet, but stop creating a new purchase
  // order when a branch has had a red expiry for more than the grace period.
  if (location && !previous.data) {
    const cutoff = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const [documents, licences] = await Promise.all([
      db.from("compliance_documents").select("expiry_date").eq("location_id", location.id).lte("expiry_date", cutoff),
      db.from("btb_staff_licences").select("expiry_date").eq("location_id", location.id).lte("expiry_date", cutoff),
    ]);
    if (documents.error) throw new BtbApiError("Compliance could not be verified before creating this order.", 503, documents.error);
    if (licences.error) throw new BtbApiError("Staff certification could not be verified before creating this order.", 503, licences.error);
    const softLocked = [...(documents.data ?? []), ...(licences.data ?? [])].some(row => !!row.expiry_date && expiredMoreThan24Hours(row.expiry_date));
    if (softLocked) throw new BtbApiError("This location has an expired compliance item over 24 hours old. New purchase orders are paused until it is resolved.", 423);
  }
  const result = await db.rpc("btb_save_order_scoped", {
    p_date: body.date, p_lines: lines, p_version: body.version,
    p_employee_id: identity.employeeId, p_actor: attributionName(identity), p_location: location?.id ?? null,
  });
  if (result.error?.code === "40001") throw new BtbApiError("This order changed on another device. Reload the saved version before applying your draft.", 409);
  dbError(result.error, "The order could not be saved. Your draft is still here.");
  if (!result.data?.[0]) throw new BtbApiError("The save was not confirmed. Reload before trying again.", 503);
  if (location) {
    const cell = (line: { par?: unknown; on_hand?: unknown }) => ({ "PAR": String(line.par ?? ""), "On hand": String(line.on_hand ?? "") });
    const before = validOrderLines(previous.data?.lines) ? previous.data.lines : [];
    const section = new Map<string, string>(BROOKS_ORDER_GUIDE.flatMap((group) => group.items.map((item) => [item.name, group.category] as const)));
    await recordEdits(db, diffSheet(
      Object.fromEntries(before.map((line) => [line.item_name, cell(line)])),
      Object.fromEntries(lines.map((line) => [line.item_name, cell(line)])),
      { tenant_id: "Between the Buns", location_id: location.id, area: "order", sheet_date: body.date,
        actor_id: identity.employeeId, actor_name: identity.name, actor_role: identity.role },
      (item) => section.get(item) ?? "",
    ));
  }
  return { order: result.data[0] };
}, { allowLocationWorkspace: true });
