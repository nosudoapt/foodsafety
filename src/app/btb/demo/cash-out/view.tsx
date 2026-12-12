"use client";
// Interactive view; page.tsx owns the request-time server gate.

import { useEffect, useState } from "react";
import BtbFeatureGate from "@/components/BtbFeatureGate";
import { Badge, Button, Card, Input, PageHeader } from "@/components/ui";
import { fetchJson } from "@/lib/fetch-json";
import { jsonRequest } from "@/components/btb/Feedback";
import {
  CASH_DENOMINATIONS,
  CASH_OUT_RETENTION_DAYS,
  cleanStaffMeals,
  commentRequired,
  countedCash,
  expectedCash,
  isoDay,
  overOrShort,
  safeCashOut,
  shortageStatus,
  cleanWastage,
  isEmptyDraft,
  parseStaffMeals,
  parseWastage,
  retentionCutoff,
  tillLeft,
  toDraft,
  totalCashIn,
  totalDropped,
  totalsFor,
  type CashOutRow,
} from "@/lib/cash-out";
import { compressImage, uploadToSupabase } from "@/lib/files";
import { parsePhotoList, photoSrc, removePhotos } from "@/lib/photos";
import { useBtbWorkspace } from "@/contexts/BtbWorkspaceContext";

const today = () => isoDay(new Date());

/** Numeric columns arrive as strings from PostgREST; the maths wants numbers. */
const normalise = (r: CashOutRow): CashOutRow => ({
  ...r,
  till_amount: Number(r.till_amount) || 0,
  cash_sale: Number(r.cash_sale) || 0,
  delivery_fees: Number(r.delivery_fees) || 0,
  driver_tips: Number(r.driver_tips) || 0,
  cash_out: Number(r.cash_out) || 0,
  safe_drop: Number(r.safe_drop) || 0,
  local_purchase: Number(r.local_purchase) || 0,
  single_trays: Number(r.single_trays) || 0,
  large_trays: Number(r.large_trays) || 0,
  review_cards: Number(r.review_cards) || 0,
  open_tickets: Number(r.open_tickets) || 0,
});

// Counts print without trailing ".00"; money always shows cents.
const fmtCount = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(2));

// End-of-day till reconciliation. Viewable by every BTB role (the matrix makes
// it view-only for staff/corporate); managers and owners fill it in.
export default function CashOutPage() {
  return (
    <BtbFeatureGate feature="cash_out">
      {(readOnly) => <CashOut readOnly={readOnly} />}
    </BtbFeatureGate>
  );
}

function CashOut({ readOnly }: { readOnly: boolean }) {
  const { identity } = useBtbWorkspace();
  const manager = identity?.role === "manager" || identity?.console === true;
  const [currentRow, setCurrentRow] = useState<CashOutRow | null>(null);
  const [tab, setTab] = useState<"today" | "history">("today");
  const [date, setDate] = useState(today);
  const [tillId, setTillId] = useState("main");
  const [cashType, setCashType] = useState<"end_of_day" | "shift_changeover">("end_of_day");
  const [form, setForm] = useState({
    till_amount: "",
    cash_sale: "",
    delivery_fees: "",
    driver_tips: "",
    cash_out: "",
    safe_drop: "",
    local_purchase: "",
    single_trays: "",
    large_trays: "",
    review_cards: "",
    open_tickets: "",
  });
  const [history, setHistory] = useState<CashOutRow[]>([]);
  const [historyOffset, setHistoryOffset] = useState(0);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Local-purchase receipt photos (ops-photos object paths) for the open day.
  const [receipts, setReceipts] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  // Wastage and staff meals are recorded beside the till count; neither changes
  // the cash maths. Blank rows are simply ignored when saving.
  const [wastage, setWastage] = useState([{ item_name: "", quantity: "" }]);
  const [staffMeals, setStaffMeals] = useState([{ staff_name: "", item: "", quantity: "" }]);
  // till count by bill and coin, float, drivers, open ticket, notes.
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [countsTouched, setCountsTouched] = useState(false);
  const [legacyCount, setLegacyCount] = useState(false);
  const [floatAmount, setFloatAmount] = useState("");
  const [drivers, setDrivers] = useState([{ name: "", fee: "", tip: "" }]);
  const [openTicketAnswer, setOpenTicketAnswer] = useState<"" | "yes" | "no">("");
  const [openTicketDetails, setOpenTicketDetails] = useState("");
  const [comment, setComment] = useState("");
  const [handoverNote, setHandoverNote] = useState("");

  // Attribution is stamped by the server from the signed-in session — the page
  // never sends a name, and never talks to a table directly.

  const loadHistory = async (offset = 0, append = false) => {
    setHistoryLoading(true);
    try {
      const result = await fetchJson<{ rows: CashOutRow[]; hasMore: boolean }>(`/api/btb/cash-out?history=1&offset=${offset}`);
      const rows = (result.rows ?? []).map(normalise);
      setHistory((previous) => append ? [...previous, ...rows] : rows);
      setHistoryHasMore(result.hasMore);
      setHistoryOffset(offset + rows.length);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load history. Please retry.");
    } finally {
      setHistoryLoading(false);
    }
  };

  // Seed the form with the selected day so re-opening yesterday's count edits it.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const { row } = await fetchJson<{ row: CashOutRow | null }>(
          `/api/btb/cash-out?date=${encodeURIComponent(date)}&till=${encodeURIComponent(tillId)}&cash_type=${cashType}`);
        if (cancelled) return;
        setCurrentRow(row);
        setForm(
          row
            ? {
                till_amount: String(Number(row.till_amount) || 0),
                cash_sale: String(Number(row.cash_sale) || 0),
                delivery_fees: String(Number(row.delivery_fees) || 0),
                driver_tips: String(Number(row.driver_tips) || 0),
                cash_out: String(Number(row.cash_out) || 0),
                safe_drop: String(Number(row.safe_drop) || 0),
                local_purchase: String(Number(row.local_purchase) || 0),
                single_trays: String(Number(row.single_trays) || 0),
                large_trays: String(Number(row.large_trays) || 0),
                review_cards: String(Number(row.review_cards) || 0),
                open_tickets: String(Number(row.open_tickets) || 0),
              }
            : { till_amount: "", cash_sale: "", delivery_fees: "", driver_tips: "", cash_out: "", safe_drop: "", local_purchase: "", single_trays: "", large_trays: "", review_cards: "", open_tickets: "" },
        );
        setReceipts(parsePhotoList(row?.local_receipts));
        const savedWastage = parseWastage(row?.wastage);
        const savedMeals = parseStaffMeals(row?.staff_meals);
        setWastage(savedWastage.length ? savedWastage.map((line) => ({ item_name: line.item_name, quantity: String(line.quantity) })) : [{ item_name: "", quantity: "" }]);
        setStaffMeals(savedMeals.length ? savedMeals.map((line) => ({ staff_name: line.staff_name, item: line.item, quantity: String(line.quantity) })) : [{ staff_name: "", item: "", quantity: "" }]);
        const savedCounts = (row?.counts ?? {}) as Record<string, number>;
        const hasBreakdown = !!row && Object.keys(savedCounts).length > 0;
        setCountsTouched(hasBreakdown);
        setLegacyCount(!!row && !hasBreakdown);
        setCounts(Object.fromEntries(CASH_DENOMINATIONS.map((d) => [d.key, savedCounts[d.key] == null ? "" : String(savedCounts[d.key])] )));
        setFloatAmount(row ? String(Number(row.float_amount) || 0) : "");
        const savedDrivers = (row?.drivers ?? []) as { name: string; fee: number; tip: number }[];
        setDrivers(savedDrivers.length ? savedDrivers.map((d) => ({ name: d.name, fee: String(d.fee), tip: String(d.tip) })) : [{ name: "", fee: "", tip: "" }]);
        setOpenTicketAnswer((row?.open_ticket_answer as "yes" | "no" | null) ?? "");
        setOpenTicketDetails(row?.open_ticket_details ?? "");
        setComment(row?.comment ?? "");
        setHandoverNote(row?.handover_note ?? "");
        setError(null);
        setSavedAt(null);
        setLoading(false);
        // History rides along with the day that just loaded (same effect, async).
        void loadHistory(0, false);
      } catch (e) {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : "Couldn't load this day. Please retry.");
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [date, tillId, cashType]);

  // A saved day may carry only fee/tip totals from before driver names were
  // recorded; keep those unless the driver list has named rows.
  const hasNamedDrivers = drivers.some((d) => d.name.trim());
  const driverFeeTotal = hasNamedDrivers
    ? drivers.reduce((s, d) => s + (Number(d.fee) || 0), 0)
    : Number(form.delivery_fees) || 0;
  const driverTipTotal = hasNamedDrivers
    ? drivers.reduce((s, d) => s + (Number(d.tip) || 0), 0)
    : Number(form.driver_tips) || 0;
  const countedNum = countsTouched ? countedCash(counts) : Number(form.till_amount) || 0;
  const draft = toDraft({ count_date: date, ...form, till_amount: countedNum, delivery_fees: driverFeeTotal, driver_tips: driverTipTotal });
  const floatNum = Number(floatAmount) || 0;
  const safeOutNum = safeCashOut(draft.cash_sale, draft.delivery_fees, draft.driver_tips, draft.local_purchase);
  const expectedNum = expectedCash(floatNum, safeOutNum);
  const diffNum = overOrShort(countedNum, expectedNum);
  const shortTone = shortageStatus(diffNum);

  const save = async (): Promise<boolean> => {
    if (readOnly || saving) return false;
    if (currentRow && ["submitted", "accepted", "approved"].includes(currentRow.workflow_status ?? "")) {
      setError("This cash-out is locked after submission.");
      return false;
    }
    if (!countsTouched && !legacyCount) {
      setError("Enter the bills and coins counted in the till before saving.");
      return false;
    }
    // the open-ticket question cannot be left blank; "yes" needs the
    // ticket number and reason before the day can be saved.
    if (!openTicketAnswer) {
      setError("Answer whether there is any open ticket (Yes or No) before saving.");
      return false;
    }
    if (openTicketAnswer === "yes" && !openTicketDetails.trim()) {
      setError("Enter the open ticket number and the reason.");
      return false;
    }
    // a shortage or overage beyond the $2 limit needs a comment.
    if (commentRequired(diffNum) && !comment.trim()) {
      setError(`The till is ${diffNum >= 0 ? "over" : "short"} by more than $2. Add a comment explaining why.`);
      return false;
    }
    if (isEmptyDraft(draft) && countedNum === 0 && !cleanWastage(wastage).length && !cleanStaffMeals(staffMeals).length) {
      setError("Nothing to save — fill in at least one amount, the till count, wastage or a staff meal first.");
      return false;
    }
    setSaving(true);
    setError(null);

    try {
      // The server atomically saves one row per date, till and shift type.
      const { row } = await fetchJson<{ row: CashOutRow }>("/api/btb/cash-out", jsonRequest({
        ...draft,
        till_id: tillId,
        local_receipts: receipts,
        wastage: cleanWastage(wastage),
        staff_meals: cleanStaffMeals(staffMeals),
        cash_type: cashType,
        float_amount: floatNum,
        counts: countsTouched ? Object.fromEntries(CASH_DENOMINATIONS.map((d) => [d.key, Math.floor(Number(counts[d.key]) || 0)])) : undefined,
        drivers: drivers.filter((d) => d.name.trim()).map((d) => ({ name: d.name.trim(), fee: Number(d.fee) || 0, tip: Number(d.tip) || 0 })),
        open_ticket_answer: openTicketAnswer || null,
        open_ticket_details: openTicketDetails,
        comment,
        handover_note: handoverNote,
      }));
      // Apply the saved row to local state — no full-page reload.
      const saved = normalise(row);
      setCurrentRow(saved);
      setHistory((prev) => [saved, ...prev.filter((r) => !(r.count_date === saved.count_date && r.till_id === saved.till_id && r.cash_type === saved.cash_type))]
        .sort((a, b) => b.count_date.localeCompare(a.count_date) || (a.till_id ?? "main").localeCompare(b.till_id ?? "main")));
      setLegacyCount(!countsTouched && !!saved);
      setSavedAt(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
      setError(null);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save this count. Your entries are still here.");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const transition = async (workflow_action: string, reason = "") => {
    setSaving(true); setError(null);
    try {
      const { row } = await fetchJson<{ row: CashOutRow }>("/api/btb/cash-out", jsonRequest({ count_date: date, till_id: tillId, cash_type: cashType, workflow_action, reason }));
      setCurrentRow(row);
      setHistory((rows) => [row, ...rows.filter((r) => r.id !== row.id)]);
    } catch (e) { setError(e instanceof Error ? e.message : "The cash-out status could not be changed."); }
    finally { setSaving(false); }
  };

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setSavedAt(null);
    setForm((f) => ({ ...f, [key]: e.target.value }));
  };

  // Receipt photos for the local purchase — compressed on-device, one object
  // per shot under receipts/{date}/ so several angles fit.
  const addReceipts = async (files: FileList | null) => {
    if (!files?.length || readOnly || uploading || (currentRow && ["submitted", "accepted", "approved"].includes(currentRow.workflow_status ?? ""))) return;
    setUploading(true);
    setError(null);
    try {
      const paths: string[] = [];
      for (const f of Array.from(files)) {
        const blob = await compressImage(f);
        const path = `receipts/${date}/${crypto.randomUUID()}.jpg`;
        await uploadToSupabase(path, blob);
        paths.push(path);
      }
      setReceipts((r) => [...r, ...paths]);
      setSavedAt(null);
    } catch (e) {
      setError(e instanceof Error ? `Receipt upload failed: ${e.message}` : "Receipt upload failed.");
    }
    setUploading(false);
  };

  const dropReceipt = async (path: string) => {
    if (readOnly || (currentRow && ["submitted", "accepted", "approved"].includes(currentRow.workflow_status ?? ""))) return;
    setReceipts((r) => r.filter((p) => p !== path));
    setSavedAt(null);
    try {
      await removePhotos([path]);
    } catch {
      // Thumbnail is already gone locally; storage cleanup is best-effort.
    }
  };

  const windowTotals = totalsFor(history);
  const cutoff = retentionCutoff(today());

  const FIELDS: { key: keyof typeof form; label: string; hint?: string; step?: string }[] = [
    { key: "cash_sale", label: "Cash Sale" },
    { key: "cash_out", label: "Cash Out", hint: "handed over" },
    { key: "safe_drop", label: "Safe", hint: "dropped" },
    { key: "local_purchase", label: "Local Purchase", hint: "paid out of the drawer" },
    { key: "single_trays", label: "Single Serving Trays", hint: "count", step: "1" },
    { key: "large_trays", label: "Large Serving Trays", hint: "count", step: "1" },
    { key: "review_cards", label: "Google Review Cards", hint: "given out", step: "1" },
    { key: "open_tickets", label: "Open Tickets", hint: "left open at close", step: "1" },
  ];

  return (
    <div>
      <PageHeader
        title="Cash Out"
        subtitle={`Till reconciliation · ${CASH_OUT_RETENTION_DAYS}-day history`}
        action={savedAt ? <Badge accent="green">Saved {savedAt}</Badge> : undefined}
      />

      <Card className="mb-6 flex flex-wrap items-center justify-between gap-3 p-4">
        <div><strong>Workflow: {currentRow?.workflow_status ?? "draft"}</strong><p className="text-sm text-slate-600">{currentRow?.review_note || (currentRow?.submitted_at ? `Submitted by ${currentRow.submitted_by ?? "staff"} · ${new Date(currentRow.submitted_at).toLocaleString()}` : "Complete the count, then submit it to lock the record for review.")}</p></div>
        <div className="flex flex-wrap gap-2">
          {!readOnly && (!currentRow?.workflow_status || ["draft", "returned"].includes(currentRow.workflow_status)) && <Button disabled={saving || loading} variant="soft" onClick={() => void save()}>Save draft</Button>}
          {!readOnly && (!currentRow?.workflow_status || ["draft", "returned"].includes(currentRow.workflow_status)) && <Button disabled={saving || loading} accent="red" onClick={async () => { if (await save()) await transition("submit"); }}>Submit & lock</Button>}
          {!manager && currentRow?.workflow_status === "submitted" && <Button disabled={saving} variant="soft" onClick={() => void transition("accept")}>Accept handover</Button>}
          {manager && ["submitted", "accepted"].includes(currentRow?.workflow_status ?? "") && <><Button disabled={saving} variant="soft" onClick={() => void transition("approve")}>Approve</Button><Button disabled={saving} variant="soft" onClick={() => { const reason = window.prompt("Reason for returning this cash-out for correction:"); if (reason?.trim()) void transition("return", reason); }}>Return with reason</Button></>}
        </div>
      </Card>

      <Card className="mb-6 p-5">
        <h2 className="mb-4 text-base font-semibold">Till count (Canadian bills and coins)</h2>
        <div className="mb-4 flex flex-wrap gap-4">
          <label className="text-sm">
            <span className="mb-1 block text-xs font-medium text-slate-500">Till ID</span>
            <Input value={tillId} maxLength={40} disabled={loading} onChange={(e) => setTillId(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 40) || "main")} className="w-40" />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-xs font-medium text-slate-500">Count type</span>
            <select aria-label="Count type" value={cashType} disabled={loading} onChange={(e) => setCashType(e.target.value as typeof cashType)} className="h-10 rounded-lg border border-slate-300 bg-white px-3">
              <option value="end_of_day">End of day</option>
              <option value="shift_changeover">Shift changeover</option>
            </select>
          </label>
        </div>
        {legacyCount && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">This older count has no bill/coin breakdown. Enter counts to update it, or leave them unchanged to preserve its recorded total.</p>}
        <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 md:grid-cols-5">
          {CASH_DENOMINATIONS.map((d) => (
            <label key={d.key} className="flex flex-col gap-1 text-sm text-slate-700">
              <span className="font-medium">{d.label}</span>
              <Input type="number" min={0} step={1} inputMode="numeric" value={counts[d.key] ?? ""} disabled={readOnly || !!(currentRow && ["submitted", "accepted", "approved"].includes(currentRow.workflow_status ?? ""))}
                onChange={(e) => { setSavedAt(null); setCountsTouched(true); setCounts((c) => ({ ...c, [d.key]: e.target.value })); }} />
            </label>
          ))}
        </div>
        <label className="mt-4 flex max-w-xs flex-col gap-1 text-sm text-slate-700">
          <span className="font-medium">Float (stays in till)</span>
          <Input type="number" min={0} step="0.01" inputMode="decimal" value={floatAmount} disabled={readOnly || !!(currentRow && ["submitted", "accepted", "approved"].includes(currentRow.workflow_status ?? ""))}
            onChange={(e) => { setSavedAt(null); setFloatAmount(e.target.value); }} />
        </label>
        <div className="mt-5 grid gap-2 border-t border-slate-200 pt-4 text-sm">
          <div className="flex justify-between"><span>Counted cash</span><b>${countedNum.toFixed(2)}</b></div>
          <div className="flex justify-between"><span>Cash out to safe <span className="text-slate-500">(sales − driver fees − tips − cash purchases)</span></span><b>${safeOutNum.toFixed(2)}</b></div>
          <div className="flex justify-between"><span>Expected cash <span className="text-slate-500">(float + cash out to safe)</span></span><b>${expectedNum.toFixed(2)}</b></div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="font-medium">Over / short</span>
            <span className="flex items-center gap-2">
              <b>{diffNum >= 0 ? "+" : ""}${diffNum.toFixed(2)}</b>
              <Badge accent={shortTone === "green" ? "green" : shortTone === "yellow" ? "amber" : "red"}>
                {shortTone === "green" ? "✓ Balanced" : shortTone === "yellow" ? "⚠ Within $2" : "✕ Over $2"}
              </Badge>
            </span>
          </div>
          {commentRequired(diffNum) && <p className="text-red-700">A comment is required: more than $2 over or short.</p>}
        </div>
      </Card>

      <Card className="mb-6 p-5">
        <h2 className="mb-4 text-base font-semibold">Drivers</h2>
        <div className="grid gap-2">
          {drivers.map((d, i) => (
            <div key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <Input placeholder="Driver name" aria-label="Driver name" value={d.name} disabled={readOnly || !!(currentRow && ["submitted", "accepted", "approved"].includes(currentRow.workflow_status ?? ""))}
                onChange={(e) => setDrivers((rows) => rows.map((r, j) => j === i ? { ...r, name: e.target.value } : r))} />
              <Input placeholder="Fee $" aria-label="Driver fee" type="number" min={0} step="0.01" inputMode="decimal" value={d.fee} disabled={readOnly || !!(currentRow && ["submitted", "accepted", "approved"].includes(currentRow.workflow_status ?? ""))}
                onChange={(e) => setDrivers((rows) => rows.map((r, j) => j === i ? { ...r, fee: e.target.value } : r))} />
              <Input placeholder="Tip $" aria-label="Driver tip" type="number" min={0} step="0.01" inputMode="decimal" value={d.tip} disabled={readOnly || !!(currentRow && ["submitted", "accepted", "approved"].includes(currentRow.workflow_status ?? ""))}
                onChange={(e) => setDrivers((rows) => rows.map((r, j) => j === i ? { ...r, tip: e.target.value } : r))} />
            </div>
          ))}
        </div>
        {!readOnly && (
          <div className="mt-3">
            <Button variant="soft" onClick={() => setDrivers((rows) => [...rows, { name: "", fee: "", tip: "" }])}>+ Add driver</Button>
          </div>
        )}
      </Card>

      <Card className="mb-6 p-5">
        <h2 className="mb-4 text-base font-semibold">Open tickets, comment and handover</h2>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-medium text-slate-700">Is there any open ticket?</span>
          <Button variant={openTicketAnswer === "yes" ? "solid" : "soft"} disabled={readOnly || !!(currentRow && ["submitted", "accepted", "approved"].includes(currentRow.workflow_status ?? ""))} onClick={() => setOpenTicketAnswer("yes")}>Yes</Button>
          <Button variant={openTicketAnswer === "no" ? "solid" : "soft"} disabled={readOnly || !!(currentRow && ["submitted", "accepted", "approved"].includes(currentRow.workflow_status ?? ""))} onClick={() => setOpenTicketAnswer("no")}>No</Button>
        </div>
        {openTicketAnswer === "yes" && (
          <Input className="mt-3" placeholder="How many, ticket/order number, reason (required)" value={openTicketDetails} disabled={readOnly || !!(currentRow && ["submitted", "accepted", "approved"].includes(currentRow.workflow_status ?? ""))}
            onChange={(e) => setOpenTicketDetails(e.target.value)} />
        )}
        <div className="mt-4 grid gap-3">
          <Input placeholder="Comment (explain any shortage)" value={comment} disabled={readOnly || !!(currentRow && ["submitted", "accepted", "approved"].includes(currentRow.workflow_status ?? ""))} onChange={(e) => setComment(e.target.value)} />
          <Input placeholder="Handover note for the next shift" value={handoverNote} disabled={readOnly || !!(currentRow && ["submitted", "accepted", "approved"].includes(currentRow.workflow_status ?? ""))} onChange={(e) => setHandoverNote(e.target.value)} />
        </div>
      </Card>

      <div className="flex gap-2 mb-6">

        <Button accent="red" variant={tab === "today" ? "solid" : "soft"} onClick={() => setTab("today")}>
          Today&apos;s Count
        </Button>
        <Button
          accent="red"
          variant={tab === "history" ? "solid" : "soft"}
          onClick={() => {
            setTab("history");
            loadHistory();
          }}
        >
          History ({CASH_OUT_RETENTION_DAYS} days)
        </Button>
      </div>

      {error && (
        <div className="mb-4 rounded-xl bg-red-50 border border-red-100 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {tab === "today" ? (
        <Card className="p-5">
          <div className="flex flex-wrap items-end gap-4">
            <label className="text-sm">
              <span className="block text-xs font-medium text-slate-500 mb-1">Date</span>
              <Input type="date" accent="red" value={date} onChange={(e) => setDate(e.target.value)} className="w-44" />
            </label>
            {FIELDS.map((f) => (
              <label key={f.key} className="text-sm grow min-w-[8rem]">
                <span className="block text-xs font-medium text-slate-500 mb-1">{f.label}</span>
                <Input
                  accent="red"
                  type="number"
                  inputMode="decimal"
                  step={f.step ?? "0.01"}
                  min="0"
                  placeholder="0.00"
                  title={f.hint}
                  value={form[f.key]}
                  onChange={set(f.key)}
                  readOnly={readOnly || !!(currentRow && ["submitted", "accepted", "approved"].includes(currentRow.workflow_status ?? ""))}
                  disabled={loading}
                />
              </label>
            ))}
          </div>

          {!readOnly && (
            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                <div className="flex items-center justify-between gap-2"><strong className="text-sm text-slate-700">Wastage</strong><Button type="button" accent="red" variant="ghost" onClick={() => setWastage((rows) => [...rows, { item_name: "", quantity: "" }])}>Add item</Button></div>
                <p className="mt-1 text-xs text-slate-500">Item name and quantity only. This is a stock/quality record — it never changes the till totals.</p>
                {wastage.map((line, index) => <div className="mt-2 flex flex-wrap items-end gap-2" key={index}>
                  <Input accent="red" placeholder="Item name" maxLength={150} value={line.item_name} onChange={(event) => setWastage((rows) => rows.map((row, i) => i === index ? { ...row, item_name: event.target.value } : row))} />
                  <Input accent="red" type="number" min="0" step="0.01" placeholder="Quantity" value={line.quantity} onChange={(event) => setWastage((rows) => rows.map((row, i) => i === index ? { ...row, quantity: event.target.value } : row))} />
                  <Button type="button" accent="red" variant="ghost" onClick={() => setWastage((rows) => rows.length === 1 ? [{ item_name: "", quantity: "" }] : rows.filter((_, i) => i !== index))}>Remove</Button>
                </div>)}
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                <div className="flex items-center justify-between gap-2"><strong className="text-sm text-slate-700">Staff meals</strong><Button type="button" accent="red" variant="ghost" onClick={() => setStaffMeals((rows) => [...rows, { staff_name: "", item: "", quantity: "" }])}>Add meal</Button></div>
                <p className="mt-1 text-xs text-slate-500">Staff name, item and quantity. This records the benefit; no price is inferred.</p>
                {staffMeals.map((line, index) => <div className="mt-2 flex flex-wrap items-end gap-2" key={index}>
                  <Input accent="red" placeholder="Staff name" maxLength={150} value={line.staff_name} onChange={(event) => setStaffMeals((rows) => rows.map((row, i) => i === index ? { ...row, staff_name: event.target.value } : row))} />
                  <Input accent="red" placeholder="Item" maxLength={150} value={line.item} onChange={(event) => setStaffMeals((rows) => rows.map((row, i) => i === index ? { ...row, item: event.target.value } : row))} />
                  <Input accent="red" type="number" min="0" step="0.01" placeholder="Qty" value={line.quantity} onChange={(event) => setStaffMeals((rows) => rows.map((row, i) => i === index ? { ...row, quantity: event.target.value } : row))} />
                  <Button type="button" accent="red" variant="ghost" onClick={() => setStaffMeals((rows) => rows.length === 1 ? [{ staff_name: "", item: "", quantity: "" }] : rows.filter((_, i) => i !== index))}>Remove</Button>
                </div>)}
              </div>
            </div>
          )}

          {!readOnly && (
            <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
              <label className="block text-xs font-medium text-slate-500 mb-2">
                Local purchase receipts — photos, as many angles as needed
              </label>
              <input
                type="file"
                accept="image/*"
                multiple
                disabled={uploading || loading}
                onChange={(e) => {
                  void addReceipts(e.target.files);
                  e.target.value = "";
                }}
                className="block text-xs text-slate-600 file:mr-2 file:rounded-lg file:border file:border-slate-300 file:bg-white file:px-3 file:py-1.5 file:text-xs file:font-semibold hover:file:bg-slate-100"
              />
              {uploading && <p className="mt-2 text-xs text-slate-400">Uploading…</p>}
              {receipts.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {receipts.map((p) => (
                    <span key={p} className="relative inline-block">
                      <a href={photoSrc(p)} target="_blank" rel="noreferrer">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={photoSrc(p)}
                          alt="Local purchase receipt"
                          className="w-16 h-16 rounded-lg border border-slate-200 object-cover bg-white"
                        />
                      </a>
                      <button
                        aria-label="Remove receipt photo"
                        onClick={() => void dropReceipt(p)}
                        className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-slate-900 text-white text-[10px] leading-none"
                      >
                        ✕
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="mt-5 grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div className="rounded-xl bg-slate-50 border border-slate-200 px-4 py-3">
              <p className="text-xl font-bold text-slate-900 tabular-nums">{totalCashIn(draft).toFixed(2)}</p>
              <p className="text-[11px] uppercase tracking-wide text-slate-500">Cash in</p>
            </div>
            <div className="rounded-xl bg-slate-50 border border-slate-200 px-4 py-3">
              <p className="text-xl font-bold text-slate-900 tabular-nums">{totalDropped(draft).toFixed(2)}</p>
              <p className="text-[11px] uppercase tracking-wide text-slate-500">Dropped</p>
            </div>
            <div
              className={`rounded-xl border px-4 py-3 ${
                tillLeft(draft) === 0
                  ? "bg-green-50 border-green-200"
                  : "bg-amber-50 border-amber-200"
              }`}
            >
              <p className="text-xl font-bold text-slate-900 tabular-nums">{tillLeft(draft).toFixed(2)}</p>
              <p className="text-[11px] uppercase tracking-wide text-slate-500">Left in till</p>
            </div>
          </div>

          {!readOnly && (
            <div className="mt-5">
              <Button accent="red" onClick={save} disabled={saving || loading}>
                {saving ? "Saving…" : "Save Cash Out"}
              </Button>
            </div>
          )}
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                  <th className="text-left px-4 py-2 font-bold">Date</th>
                  <th className="text-left px-3 py-2 font-bold">Till ID</th>
                  <th className="text-left px-3 py-2 font-bold">Type</th>
                  <th className="text-right px-3 py-2 font-bold">Till</th>
                  <th className="text-right px-3 py-2 font-bold">Sale</th>
                  <th className="text-right px-3 py-2 font-bold">Fees</th>
                  <th className="text-right px-3 py-2 font-bold">Tips</th>
                  <th className="text-right px-3 py-2 font-bold">Cash Out</th>
                  <th className="text-right px-3 py-2 font-bold">Safe</th>
                  <th className="text-right px-3 py-2 font-bold">Local Purch.</th>
                  <th className="text-right px-3 py-2 font-bold">Single Tray</th>
                  <th className="text-right px-3 py-2 font-bold">Large Tray</th>
                  <th className="text-right px-3 py-2 font-bold">Review Cards</th>
                  <th className="text-right px-3 py-2 font-bold">Open Tick.</th>
                  <th className="text-right px-3 py-2 font-bold">Left</th>
                  <th className="text-left px-4 py-2 font-bold">By</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={16} className="px-4 py-8 text-center text-slate-400">
                      Loading…
                    </td>
                  </tr>
                ) : history.length === 0 ? (
                  <tr>
                    <td colSpan={16} className="px-4 py-8 text-center text-slate-400">
                      No cash-outs since {cutoff}
                    </td>
                  </tr>
                ) : (
                  history.map((r) => (
                    <tr key={r.id} className="border-t border-slate-100">
                      <td className="px-4 py-2 font-medium text-slate-900">
                        {r.count_date}
                        {parsePhotoList(r.local_receipts).length > 0 && (
                          <span className="ml-1 text-[10px]" title={`${parsePhotoList(r.local_receipts).length} receipt photo(s)`}>
                            🧾{parsePhotoList(r.local_receipts).length}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2">{r.till_id ?? "main"}</td>
                      <td className="px-3 py-2">{r.cash_type === "shift_changeover" ? "Changeover" : "End of day"}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.till_amount.toFixed(2)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.cash_sale.toFixed(2)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.delivery_fees.toFixed(2)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.driver_tips.toFixed(2)}</td>
                      <td className="px-3 py-2 text-right tabular-nums font-semibold">{r.cash_out.toFixed(2)}</td>
                      <td className="px-3 py-2 text-right tabular-nums font-semibold">{r.safe_drop.toFixed(2)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.local_purchase.toFixed(2)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{fmtCount(r.single_trays)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{fmtCount(r.large_trays)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{fmtCount(r.review_cards)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{fmtCount(r.open_tickets)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{tillLeft(r).toFixed(2)}</td>
                      <td className="px-4 py-2 text-slate-500">{r.created_by ?? "—"}</td>
                    </tr>
                  ))
                )}
              </tbody>
              {!loading && history.length > 0 && (
                <tfoot>
                  <tr className="bg-slate-50 font-bold text-slate-900">
                    <td className="px-4 py-2">Totals ({history.length} till counts)</td>
                    <td className="px-3 py-2 text-right tabular-nums">{windowTotals.till_amount.toFixed(2)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{windowTotals.cash_sale.toFixed(2)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{windowTotals.delivery_fees.toFixed(2)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{windowTotals.driver_tips.toFixed(2)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{windowTotals.cash_out.toFixed(2)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{windowTotals.safe_drop.toFixed(2)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{windowTotals.local_purchase.toFixed(2)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtCount(windowTotals.single_trays)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtCount(windowTotals.large_trays)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtCount(windowTotals.review_cards)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtCount(windowTotals.open_tickets)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {tillLeft(windowTotals).toFixed(2)}
                    </td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          {historyHasMore && <div className="border-t border-slate-100 p-3 text-center"><Button variant="soft" disabled={historyLoading} onClick={() => loadHistory(historyOffset, true)}>{historyLoading ? "Loading…" : "Load older counts"}</Button></div>}
        </Card>
      )}
    </div>
  );
}
