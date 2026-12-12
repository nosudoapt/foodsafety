-- Cash-out denomination, till and shift reconciliation. Forward migration:
-- keep applied schema-cash-out.sql (step 16) immutable.
BEGIN;

ALTER TABLE public.cash_outs
  ADD COLUMN IF NOT EXISTS cash_type text NOT NULL DEFAULT 'end_of_day',
  ADD COLUMN IF NOT EXISTS till_id text NOT NULL DEFAULT 'main',
  ADD COLUMN IF NOT EXISTS float_amount numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS drivers jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS open_ticket_answer text,
  ADD COLUMN IF NOT EXISTS open_ticket_details text,
  ADD COLUMN IF NOT EXISTS comment text,
  ADD COLUMN IF NOT EXISTS handover_note text;

ALTER TABLE public.cash_outs DROP CONSTRAINT IF EXISTS cash_outs_cash_type_check;
ALTER TABLE public.cash_outs ADD CONSTRAINT cash_outs_cash_type_check
  CHECK (cash_type IN ('shift_changeover', 'end_of_day'));
ALTER TABLE public.cash_outs DROP CONSTRAINT IF EXISTS cash_outs_till_id_check;
ALTER TABLE public.cash_outs ADD CONSTRAINT cash_outs_till_id_check
  CHECK (till_id ~ '^[a-z0-9][a-z0-9-]{0,39}$');
ALTER TABLE public.cash_outs DROP CONSTRAINT IF EXISTS cash_outs_counts_object_check;
ALTER TABLE public.cash_outs ADD CONSTRAINT cash_outs_counts_object_check
  CHECK (jsonb_typeof(counts) = 'object');
ALTER TABLE public.cash_outs DROP CONSTRAINT IF EXISTS cash_outs_drivers_array_check;
ALTER TABLE public.cash_outs ADD CONSTRAINT cash_outs_drivers_array_check
  CHECK (jsonb_typeof(drivers) = 'array');
ALTER TABLE public.cash_outs DROP CONSTRAINT IF EXISTS cash_outs_open_ticket_answer_check;
ALTER TABLE public.cash_outs ADD CONSTRAINT cash_outs_open_ticket_answer_check
  CHECK (open_ticket_answer IS NULL OR open_ticket_answer IN ('yes', 'no'));

-- A branch may have one count for each till and shift type each day. Step 56's
-- one-count-per-branch/day index is replaced without rewriting or deleting rows.
DROP INDEX IF EXISTS public.cash_outs_branch_date;
CREATE UNIQUE INDEX IF NOT EXISTS cash_outs_branch_till_date
  ON public.cash_outs(location_id, count_date, till_id, cash_type);
CREATE UNIQUE INDEX IF NOT EXISTS cash_outs_legacy_till_date
  ON public.cash_outs(count_date, till_id, cash_type) WHERE location_id IS NULL;

-- Cash-out data is read and written only by the server-owned API/service role.
ALTER TABLE public.cash_outs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cash_outs_public_all ON public.cash_outs;
DROP POLICY IF EXISTS cash_outs_public_read ON public.cash_outs;
REVOKE ALL ON public.cash_outs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cash_outs TO service_role;

CREATE OR REPLACE FUNCTION public.purge_cash_outs()
RETURNS void LANGUAGE sql AS $$
  DELETE FROM public.cash_outs WHERE count_date < CURRENT_DATE - INTERVAL '730 days';
$$;
REVOKE ALL ON FUNCTION public.purge_cash_outs() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_cash_outs() TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
