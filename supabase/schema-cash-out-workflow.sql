-- Step 67: submitted cash-outs lock; manager review and staff handover are audited.
BEGIN;
ALTER TABLE public.cash_outs
  ADD COLUMN IF NOT EXISTS workflow_status text NOT NULL DEFAULT 'draft',
  ADD COLUMN IF NOT EXISTS submitted_by text,
  ADD COLUMN IF NOT EXISTS submitted_at timestamptz,
  ADD COLUMN IF NOT EXISTS accepted_by text,
  ADD COLUMN IF NOT EXISTS accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS reviewed_by text,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS review_note text,
  ADD COLUMN IF NOT EXISTS returned_at timestamptz;
ALTER TABLE public.cash_outs DROP CONSTRAINT IF EXISTS cash_outs_workflow_status_check;
ALTER TABLE public.cash_outs ADD CONSTRAINT cash_outs_workflow_status_check CHECK (workflow_status IN ('draft','submitted','accepted','returned','approved'));
CREATE TABLE IF NOT EXISTS public.cash_out_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cash_out_id uuid NOT NULL,
  location_id uuid,
  actor text NOT NULL,
  action text NOT NULL CHECK (action IN ('submitted','accepted','approved','returned','corrected')),
  reason text,
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cash_out_audit_location_time ON public.cash_out_audit(location_id,created_at DESC);
ALTER TABLE public.cash_out_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cash_out_audit FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.cash_out_audit TO service_role;
NOTIFY pgrst,'reload schema';

-- Status change and audit snapshot are one transaction; audit history is append-only.
CREATE OR REPLACE FUNCTION public.cash_out_audit_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Cash-out audit history is append-only' USING ERRCODE='42501';
END $$;
DROP TRIGGER IF EXISTS cash_out_audit_immutable ON public.cash_out_audit;
CREATE TRIGGER cash_out_audit_immutable BEFORE UPDATE OR DELETE ON public.cash_out_audit
  FOR EACH ROW EXECUTE FUNCTION public.cash_out_audit_immutable();

CREATE OR REPLACE FUNCTION public.cash_out_transition(
  p_cash_out_id uuid, p_location uuid, p_action text, p_actor text, p_reason text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE row_data public.cash_outs%ROWTYPE; audit_action text;
BEGIN
  SELECT * INTO row_data FROM public.cash_outs
    WHERE id=p_cash_out_id AND location_id IS NOT DISTINCT FROM p_location FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cash-out not found' USING ERRCODE='P0002'; END IF;
  IF p_action='submitted' AND row_data.workflow_status IN ('draft','returned') THEN
    UPDATE public.cash_outs SET workflow_status='submitted', submitted_by=p_actor, submitted_at=now(), review_note=NULL WHERE id=p_cash_out_id;
    audit_action := 'submitted';
  ELSIF p_action='accepted' AND row_data.workflow_status='submitted' THEN
    UPDATE public.cash_outs SET workflow_status='accepted', accepted_by=p_actor, accepted_at=now() WHERE id=p_cash_out_id;
    audit_action := 'accepted';
  ELSIF p_action='approved' AND row_data.workflow_status IN ('submitted','accepted') THEN
    UPDATE public.cash_outs SET workflow_status='approved', reviewed_by=p_actor, reviewed_at=now(), review_note=NULLIF(p_reason,'') WHERE id=p_cash_out_id;
    audit_action := 'approved';
  ELSIF p_action='returned' AND row_data.workflow_status IN ('submitted','accepted') AND length(trim(coalesce(p_reason,'')))>0 THEN
    UPDATE public.cash_outs SET workflow_status='returned', reviewed_by=p_actor, reviewed_at=now(), review_note=p_reason, returned_at=now() WHERE id=p_cash_out_id;
    audit_action := 'returned';
  ELSE
    RAISE EXCEPTION 'Invalid cash-out transition' USING ERRCODE='40001';
  END IF;
  SELECT * INTO row_data FROM public.cash_outs WHERE id=p_cash_out_id;
  INSERT INTO public.cash_out_audit(cash_out_id,location_id,actor,action,reason,snapshot)
  VALUES(p_cash_out_id,p_location,p_actor,audit_action,NULLIF(p_reason,''),to_jsonb(row_data));
  RETURN to_jsonb(row_data);
END $$;
REVOKE ALL ON FUNCTION public.cash_out_transition(uuid,uuid,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cash_out_transition(uuid,uuid,text,text,text) TO service_role;

COMMIT;
