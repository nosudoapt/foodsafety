import { btbRequestLocation, btbRoute, BtbApiError, dbError, readBody } from "@/lib/btb-api";
import { btbToday, isIsoDate } from "@/lib/btb-team";
import {
  CASH_DENOMINATIONS, cleanStaffMeals, cleanWastage, countedCash, commentRequired,
  expectedCash, overOrShort, retentionCutoff, safeCashOut,
} from "@/lib/cash-out";
import { locationColumn, withLocation, type BtbLocationContext } from "@/lib/btb-location-context";

/** End-of-day till count. Everyone reads their branch's count; only a manager
 *  writes one (the feature matrix decides — see btb-access). The branch and the
 *  person come from the session, never from the request body. A shared tablet
 *  keeps the legacy unowned tenant it has always used. */
const COLUMNS = [
  "id", "count_date", "till_amount", "cash_sale", "delivery_fees", "driver_tips", "cash_out", "safe_drop",
  "local_purchase", "single_trays", "large_trays", "review_cards", "open_tickets", "local_receipts",
  "wastage", "staff_meals", "created_by", "created_at", "cash_type", "till_id", "float_amount", "counts", "drivers",
  "open_ticket_answer", "open_ticket_details", "comment", "handover_note",
  "workflow_status", "submitted_by", "submitted_at", "accepted_by", "accepted_at", "reviewed_by", "reviewed_at", "review_note", "returned_at",
].join(", ");

const amount = (value: unknown): number => {
  const parsed = Number(value ?? 0);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 999_999) throw new BtbApiError("Enter amounts of zero or more.", 400);
  return Math.round(parsed * 100) / 100;
};
const DENOMINATION_KEYS = CASH_DENOMINATIONS.map((d) => d.key);
/** whole-number counts per bill/coin; anything missing or junk is refused rather than guessed. */
const denominationCounts = (value: unknown): Record<string, number> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new BtbApiError("Enter a count for each bill and coin.", 400);
  const source = value as Record<string, unknown>;
  if (Object.keys(source).some((key) => !DENOMINATION_KEYS.includes(key as (typeof DENOMINATION_KEYS)[number]))) {
    throw new BtbApiError("The till count contains an unknown denomination.", 400);
  }
  return Object.fromEntries(DENOMINATION_KEYS.map((key) => {
    const n = Number(source[key] ?? 0);
    if (!Number.isInteger(n) || n < 0 || n > 99_999) throw new BtbApiError("Enter a whole number of zero or more for each bill and coin.", 400);
    return [key, n];
  }));
};
/** each driver has a name plus fee and tip paid in cash. */
const driverLines = (value: unknown): { name: string; fee: number; tip: number }[] => {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 30) throw new BtbApiError("Enter no more than 30 driver rows.", 400);
  return value.flatMap((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new BtbApiError("Check each driver row.", 400);
    const r = row as { name?: unknown; fee?: unknown; tip?: unknown };
    const name = typeof r.name === "string" ? r.name.trim().slice(0, 100) : "";
    const fee = amount(r.fee);
    const tip = amount(r.tip);
    if (!name && (fee > 0 || tip > 0)) throw new BtbApiError("Add a name for each driver with a fee or tip.", 400);
    return name ? [{ name, fee, tip }] : [];
  });
};
const tillKey = (value: unknown): string => {
  const key = typeof value === "string" && value.trim() ? value.trim().toLowerCase() : "main";
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(key)) throw new BtbApiError("Use a till name with letters, numbers or hyphens (40 characters max).", 400);
  return key;
};
const cashType = (value: unknown): "end_of_day" | "shift_changeover" => {
  if (value == null || value === "end_of_day") return "end_of_day";
  if (value === "shift_changeover") return value;
  throw new BtbApiError("Choose end-of-day or shift-changeover.", 400);
};
const receipts = (value: unknown): string => JSON.stringify(
  Array.isArray(value) ? value.filter((item) => typeof item === "string" && item.length <= 400).slice(0, 8) : [],
);

function branchOrLegacy(
  context: { identity: { employeeId?: string | null } },
  location: BtbLocationContext | null,
): BtbLocationContext | null {
  if (!location && context.identity.employeeId) {
    throw new BtbApiError("No branch is assigned to your account. Ask your manager to assign one.", 403);
  }
  return location;
}

function cashOutScope<Q>(query: Q, location: BtbLocationContext | null): Q {
  if (location) return withLocation(query, location);
  return (query as { is: (column: string, value: null) => Q }).is("location_id", null);
}

export const GET = btbRoute("cash_out", false, async (context, request) => {
  const { db } = context;
  const location = branchOrLegacy(context, await btbRequestLocation(context, request));
  const params = new URL(request.url).searchParams;

  if (params.get("history")) {
    const requestedOffset = Number(params.get("offset") ?? 0);
    const offset = Number.isInteger(requestedOffset) ? Math.max(0, Math.min(requestedOffset, 7300)) : 0;
    const result = await cashOutScope(db.from("cash_outs").select(COLUMNS), location)
      .gte("count_date", retentionCutoff(btbToday()))
      .order("count_date", { ascending: false }).order("till_id").order("cash_type")
      .range(offset, offset + 50);
    dbError(result.error, "The cash-out history could not be loaded. Please retry.");
    const rows = result.data ?? [];
    return { rows: rows.slice(0, 50), hasMore: rows.length > 50, location: location ? { id: location.id, name: location.name } : null };
  }

  const date = params.get("date");
  if (!isIsoDate(date)) throw new BtbApiError("Choose a valid date.", 400);
  const till = tillKey(params.get("till"));
  const type = cashType(params.get("cash_type"));
  const result = await cashOutScope(db.from("cash_outs").select(COLUMNS), location)
    .eq("count_date", date).eq("till_id", till).eq("cash_type", type).maybeSingle();
  dbError(result.error, "This day could not be loaded. Please retry.");
  return { row: result.data ?? null };
}, { allowLocationWorkspace: true });

export const POST = btbRoute("cash_out", false, async (context, request) => {
  const { db, identity } = context;
  const location = branchOrLegacy(context, await btbRequestLocation(context, request));
  const body = await readBody(request);
  const manager = identity.role === "manager" || identity.console === true;
  const workflowAction = typeof body.workflow_action === "string" ? body.workflow_action : "save";
  const countDate = body.count_date;
  if (!isIsoDate(countDate)) throw new BtbApiError("Choose a valid date.", 400);
  const targetTill = tillKey(body.till_id);
  const targetType = cashType(body.cash_type);
  const existingResult = await cashOutScope(db.from("cash_outs").select(COLUMNS), location)
    .eq("count_date", countDate).eq("till_id", targetTill).eq("cash_type", targetType).maybeSingle();
  dbError(existingResult.error, "This cash-out could not be loaded. Please retry.");
  const existing = existingResult.data as unknown as Record<string, any> | null;
  if (workflowAction !== "save") {
    if (!existing) throw new BtbApiError("Save the cash-out draft before changing its status.", 409);
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
    let action: string;
    if (workflowAction === "submit") {
      if (!manager && (!identity.employeeId || !["staff", "supervisor"].includes(identity.role))) throw new BtbApiError("Only assigned staff can submit a cash-out.", 403);
      if (existing.workflow_status === "submitted" || existing.workflow_status === "accepted" || existing.workflow_status === "approved") throw new BtbApiError("This cash-out has already been submitted and is locked.", 409);
      action = "submitted";
    } else if (workflowAction === "accept") {
      if (manager || !identity.employeeId) throw new BtbApiError("Only incoming staff can accept a handover.", 403);
      if (existing.workflow_status !== "submitted") throw new BtbApiError("Only a submitted cash-out can be accepted.", 409);
      action = "accepted";
    } else if (workflowAction === "approve" || workflowAction === "return") {
      if (!manager) throw new BtbApiError("Only a manager can review cash-outs.", 403);
      if (!["submitted", "accepted"].includes(existing.workflow_status)) throw new BtbApiError("This cash-out is not waiting for review.", 409);
      if (workflowAction === "return" && !reason) throw new BtbApiError("Add a reason before returning this cash-out.", 400);
      action = workflowAction === "approve" ? "approved" : "returned";
    } else {
      throw new BtbApiError("Choose a valid cash-out action.", 400);
    }
    const changed = await db.rpc("cash_out_transition", {
      p_cash_out_id: existing.id, p_location: location?.id ?? null, p_action: action,
      p_actor: identity.name, p_reason: reason || null,
    });
    dbError(changed.error, "The cash-out status could not be updated.");
    return { ok: true, row: changed.data };
  }
  if (existing && ["submitted", "accepted", "approved"].includes(existing.workflow_status)) {
    throw new BtbApiError("Submitted cash-outs are locked. A manager must return it with a reason before correction.", 403);
  }
  if (!manager && !["staff", "supervisor"].includes(identity.role)) throw new BtbApiError("Only assigned staff can save a cash-out draft.", 403);
  if (!identity.employeeId && !manager) throw new BtbApiError("Sign in with your assigned staff account to save a draft.", 403);
  if (countDate > btbToday()) throw new BtbApiError("A till count cannot be dated in the future.", 400);

  // the open-ticket question cannot be left blank, and "yes" needs the
  // ticket number and reason.
  const ticketAnswer = body.open_ticket_answer === "yes" || body.open_ticket_answer === "no" ? body.open_ticket_answer : null;
  if (!ticketAnswer) throw new BtbApiError("Answer whether there is an open ticket (yes or no).", 400);
  const ticketDetails = typeof body.open_ticket_details === "string" ? body.open_ticket_details.trim().slice(0, 300) : "";
  if (ticketAnswer === "yes" && !ticketDetails) throw new BtbApiError("Enter the open ticket number and the reason.", 400);

  const tillId = tillKey(body.till_id);
  const type = cashType(body.cash_type);
  const hasCounts = body.counts !== undefined && body.counts !== null;
  const counts = hasCounts ? denominationCounts(body.counts) : null;
  const tillAmount = hasCounts ? countedCash(counts!) : amount(body.till_amount);
  const floatAmount = amount(body.float_amount);
  const cashSale = amount(body.cash_sale);
  const localPurchase = amount(body.local_purchase);
  const driverRows = driverLines(body.drivers);
  const driverFeeTotal = driverRows.reduce((sum, d) => sum + d.fee, 0);
  const driverTipTotal = driverRows.reduce((sum, d) => sum + d.tip, 0);
  // The named driver list is the source of truth; a legacy caller with only the
  // two totals still gets the same maths.
  const driverFees = driverRows.length ? driverFeeTotal : amount(body.delivery_fees);
  const driverTips = driverRows.length ? driverTipTotal : amount(body.driver_tips);

  // a comment is required when the till is over or short by more than
  // the shortage limit. The server re-derives the numbers; it never trusts a
  // browser-supplied difference.
  const safeOut = safeCashOut(cashSale, driverFees, driverTips, localPurchase);
  const expected = expectedCash(floatAmount, safeOut);
  const difference = overOrShort(tillAmount, expected);
  const comment = typeof body.comment === "string" ? body.comment.trim().slice(0, 1000) : "";
  if (commentRequired(difference) && !comment) {
    throw new BtbApiError("Add a comment explaining why the till is over or short by more than $2.", 400);
  }

  const payload = {
    count_date: countDate,
    till_amount: tillAmount, cash_sale: cashSale,
    delivery_fees: driverFees, driver_tips: driverTips,
    cash_out: amount(body.cash_out), safe_drop: amount(body.safe_drop),
    local_purchase: localPurchase,
    single_trays: amount(body.single_trays), large_trays: amount(body.large_trays),
    review_cards: amount(body.review_cards), open_tickets: amount(body.open_tickets),
    local_receipts: receipts(body.local_receipts),
    till_id: tillId,
    cash_type: type,
    float_amount: floatAmount,
    ...(counts ? { counts } : {}),
    drivers: driverRows,
    open_ticket_answer: ticketAnswer,
    open_ticket_details: ticketDetails || null,
    comment: comment || null,
    handover_note: typeof body.handover_note === "string" ? body.handover_note.trim().slice(0, 1000) : null,
    wastage: cleanWastage((Array.isArray(body.wastage) ? body.wastage : []) as { item_name: string; quantity: string | number }[]),
    staff_meals: cleanStaffMeals((Array.isArray(body.staff_meals) ? body.staff_meals : []) as { staff_name: string; item: string; quantity: string | number }[]),
    created_by: identity.name,
    workflow_status: existing?.workflow_status === "returned" && manager ? "draft" : existing?.workflow_status ?? "draft",
    ...(existing?.workflow_status === "returned" && manager ? { review_note: null, returned_at: null } : {}),
  };

  // One till count per branch per till per day: rewrite that till's row in place
  // instead of stacking a second one; each till is counted separately.
  if (location) {
    // PostgreSQL upsert is atomic under simultaneous saves. The composite unique
    // index is installed by schema-cash-out-reconciliation.sql.
    const saved = await db.from("cash_outs").upsert(
      { location_id: location.id, ...payload },
      { onConflict: "location_id,count_date,till_id,cash_type" },
    ).select(COLUMNS).single();
    dbError(saved.error, "The till count could not be saved. Your entries are still here.");
    return { ok: true, row: saved.data };
  }

  // Shared legacy tablet rows have no location id, so keep their explicit
  // lookup/update path; the legacy partial unique index still protects inserts.
  const found = await db.from("cash_outs").select("id")
    .is("location_id", null).eq("count_date", countDate).eq("till_id", tillId).eq("cash_type", type)
    .limit(1).maybeSingle();
  dbError(found.error, "This day could not be checked. Please retry.");
  if (found.data?.id) {
    const updated = await db.from("cash_outs").update(payload).eq("id", found.data.id)
      .select(COLUMNS).maybeSingle();
    dbError(updated.error, "The till count could not be saved. Your entries are still here.");
    if (updated.data) return { ok: true, row: updated.data };
  }
  const created = await db.from("cash_outs").insert({ location_id: location ? locationColumn(location) : null, ...payload })
    .select(COLUMNS).single();
  dbError(created.error, "The till count could not be saved. Your entries are still here.");
  return { ok: true, row: created.data };
}, { allowLocationWorkspace: true });
