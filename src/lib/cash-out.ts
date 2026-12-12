// Cash Out — till reconciliation math and the 730-day retention window. Pure
// helpers so the page and the tests agree on what each number means.

export interface CashOutDraft {
  /** ISO date (YYYY-MM-DD) of the shift being closed. */
  count_date: string;
  till_amount: number;
  cash_sale: number;
  delivery_fees: number;
  driver_tips: number;
  /** Amount handed over / dropped from the drawer. */
  cash_out: number;
  /** Amount moved to the safe. */
  safe_drop: number;
  /** Cash paid out of the drawer for local purchases. */
  local_purchase: number;
  /** Catering counts — trays, review cards handed out, tickets left open. */
  single_trays: number;
  large_trays: number;
  review_cards: number;
  open_tickets: number;
}

export interface WastageLine { item_name: string; quantity: number }
export interface StaffMealLine { staff_name: string; item: string; quantity: number }

export interface CashOutRow extends CashOutDraft {
  id: string;
  /** JSON array of ops-photos object paths for local-purchase receipts. */
  local_receipts?: string | null;
  wastage?: WastageLine[] | null;
  staff_meals?: StaffMealLine[] | null;
  cash_type?: "shift_changeover" | "end_of_day";
  till_id?: string;
  float_amount?: number | string | null;
  counts?: Record<string, number> | null;
  drivers?: { name: string; fee: number; tip: number }[] | null;
  open_ticket_answer?: "yes" | "no" | null;
  open_ticket_details?: string | null;
  comment?: string | null;
  handover_note?: string | null;
  created_by?: string | null;
  created_at?: string;
  workflow_status?: "draft" | "submitted" | "accepted" | "returned" | "approved";
  submitted_by?: string | null;
  submitted_at?: string | null;
  accepted_by?: string | null;
  accepted_at?: string | null;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  review_note?: string | null;
}

/** Trim and drop blank lines; quantities must be positive numbers. */
export function cleanWastage(lines: readonly { item_name: string; quantity: string | number }[]): WastageLine[] {
  return lines.flatMap((line) => {
    const item = line.item_name.trim();
    const quantity = typeof line.quantity === "number" ? line.quantity : Number(line.quantity);
    return item && Number.isFinite(quantity) && quantity > 0 ? [{ item_name: item.slice(0, 150), quantity: round2(quantity) }] : [];
  });
}

export function cleanStaffMeals(lines: readonly { staff_name: string; item: string; quantity: string | number }[]): StaffMealLine[] {
  return lines.flatMap((line) => {
    const staff = line.staff_name.trim();
    const item = line.item.trim();
    const quantity = typeof line.quantity === "number" ? line.quantity : Number(line.quantity);
    return staff && item && Number.isFinite(quantity) && quantity > 0
      ? [{ staff_name: staff.slice(0, 150), item: item.slice(0, 150), quantity: round2(quantity) }] : [];
  });
}

export function parseWastage(value: unknown): WastageLine[] {
  return Array.isArray(value) ? cleanWastage(value as { item_name: string; quantity: string | number }[]) : [];
}

export function parseStaffMeals(value: unknown): StaffMealLine[] {
  return Array.isArray(value) ? cleanStaffMeals(value as { staff_name: string; item: string; quantity: string | number }[]) : [];
}

/** all records are kept for 2 years (730 days). */
export const CASH_OUT_RETENTION_DAYS = 730;

/** the cash that goes to the safe after driver fees, tips and cash purchases. */
export const safeCashOut = (cashSale: number, driverFees: number, driverTips: number, cashPurchases: number): number =>
  round2(num(cashSale) - num(driverFees) - num(driverTips) - num(cashPurchases));

/** Canadian bills and coins, value in dollars per unit. Pennies are not counted. */
export const CASH_DENOMINATIONS = [
  { key: "bill_100", label: "$100", value: 100 },
  { key: "bill_50", label: "$50", value: 50 },
  { key: "bill_20", label: "$20", value: 20 },
  { key: "bill_10", label: "$10", value: 10 },
  { key: "bill_5", label: "$5", value: 5 },
  { key: "coin_2", label: "$2 toonie", value: 2 },
  { key: "coin_1", label: "$1 loonie", value: 1 },
  { key: "coin_025", label: "25¢ quarter", value: 0.25 },
  { key: "coin_010", label: "10¢ dime", value: 0.1 },
  { key: "coin_005", label: "5¢ nickel", value: 0.05 },
] as const;

export type DenominationKey = (typeof CASH_DENOMINATIONS)[number]["key"];
export type DenominationCounts = Record<DenominationKey, number>;

/** counts per denomination → Counted cash. Blank/junk counts as 0. */
export function countedCash(counts: Partial<Record<DenominationKey, string | number | null | undefined>>): number {
  return round2(
    CASH_DENOMINATIONS.reduce((sum, d) => {
      const n = Math.max(0, Math.floor(num(counts[d.key])));
      return sum + n * d.value;
    }, 0),
  );
}

/** Expected cash = Float + Cash out to safe. */
export const expectedCash = (float: number, safeOut: number): number => round2(num(float) + num(safeOut));

/** Over or short = Counted cash − Expected cash (positive = over). */
export const overOrShort = (counted: number, expected: number): number => round2(num(counted) - num(expected));

/** green at zero, yellow up to the limit (default $2), red above it. */
export function shortageStatus(diff: number, limit = 2): "green" | "yellow" | "red" {
  const abs = Math.abs(num(diff));
  if (abs === 0) return "green";
  return abs <= limit ? "yellow" : "red";
}

/** a comment is required when the difference is above the limit. */
export const commentRequired = (diff: number, limit = 2): boolean => shortageStatus(diff, limit) === "red";

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Form strings / NULLs → a number (blank and junk both count as 0). */
export function num(value: string | number | null | undefined): number {
  const n = typeof value === "number" ? value : parseFloat(value ?? "");
  return Number.isFinite(n) ? n : 0;
}

/** Everything the form collects, normalised for save or maths. */
export function toDraft(input: {
  count_date: string;
  till_amount: string | number;
  cash_sale: string | number;
  delivery_fees: string | number;
  driver_tips: string | number;
  cash_out: string | number;
  safe_drop: string | number;
  local_purchase?: string | number;
  single_trays?: string | number;
  large_trays?: string | number;
  review_cards?: string | number;
  open_tickets?: string | number;
}): CashOutDraft {
  return {
    count_date: input.count_date,
    till_amount: round2(num(input.till_amount)),
    cash_sale: round2(num(input.cash_sale)),
    delivery_fees: round2(num(input.delivery_fees)),
    driver_tips: round2(num(input.driver_tips)),
    cash_out: round2(num(input.cash_out)),
    safe_drop: round2(num(input.safe_drop)),
    local_purchase: round2(num(input.local_purchase)),
    single_trays: round2(num(input.single_trays)),
    large_trays: round2(num(input.large_trays)),
    review_cards: round2(num(input.review_cards)),
    open_tickets: round2(num(input.open_tickets)),
  };
}

/** Cash that came across the counter: sales + delivery fees + driver tips. */
export const totalCashIn = (d: CashOutDraft): number =>
  round2(num(d.cash_sale) + num(d.delivery_fees) + num(d.driver_tips));

/** What actually left the drawer: the hand-over plus the safe drop plus local purchases. */
export const totalDropped = (d: CashOutDraft): number =>
  round2(num(d.cash_out) + num(d.safe_drop) + num(d.local_purchase));

/** Still in the till after the drop — anything other than 0 wants a recount. */
export const tillLeft = (d: CashOutDraft): number =>
  round2(num(d.till_amount) - totalDropped(d));

/** A row with no numbers at all — not worth writing to the table. */
export const isEmptyDraft = (d: CashOutDraft): boolean =>
  [
    d.till_amount,
    d.cash_sale,
    d.delivery_fees,
    d.driver_tips,
    d.cash_out,
    d.safe_drop,
    d.local_purchase,
    d.single_trays,
    d.large_trays,
    d.review_cards,
    d.open_tickets,
  ].every((v) => num(v) === 0);

/** Sums across a history window, for the totals row. */
export function totalsFor(rows: readonly CashOutDraft[]): CashOutDraft {
  return rows.reduce<CashOutDraft>(
    (acc, r) => ({
      count_date: acc.count_date,
      till_amount: round2(acc.till_amount + num(r.till_amount)),
      cash_sale: round2(acc.cash_sale + num(r.cash_sale)),
      delivery_fees: round2(acc.delivery_fees + num(r.delivery_fees)),
      driver_tips: round2(acc.driver_tips + num(r.driver_tips)),
      cash_out: round2(acc.cash_out + num(r.cash_out)),
      safe_drop: round2(acc.safe_drop + num(r.safe_drop)),
      local_purchase: round2(acc.local_purchase + num(r.local_purchase)),
      single_trays: round2(acc.single_trays + num(r.single_trays)),
      large_trays: round2(acc.large_trays + num(r.large_trays)),
      review_cards: round2(acc.review_cards + num(r.review_cards)),
      open_tickets: round2(acc.open_tickets + num(r.open_tickets)),
    }),
    { count_date: "", till_amount: 0, cash_sale: 0, delivery_fees: 0, driver_tips: 0, cash_out: 0, safe_drop: 0, local_purchase: 0, single_trays: 0, large_trays: 0, review_cards: 0, open_tickets: 0 },
  );
}

// --- date helpers (noon-local so DST never shifts the calendar day) ---
const dayOf = (iso: string) => new Date(`${iso}T12:00:00`);

/** Local YYYY-MM-DD for a Date — toISOString() would jump across timezones. */
export function isoDay(d: Date): string {
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** Oldest date still kept: 30 days including today. */
export function retentionCutoff(today: string): string {
  const d = dayOf(today);
  d.setDate(d.getDate() - (CASH_OUT_RETENTION_DAYS - 1));
  return isoDay(d);
}

/** Inside the retention window (cutoff ≤ date ≤ today)? */
export function withinRetention(date: string, today: string): boolean {
  return date >= retentionCutoff(today) && date <= today;
}
