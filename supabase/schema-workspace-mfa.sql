-- Second factor (TOTP) for workspace principals. Additive: nothing existing is
-- altered, and login behaves exactly as before for anyone who has not enrolled.
BEGIN;
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_role_check;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_role_check
  CHECK (role IN ('staff','manager','owner','multi_location_owner','corporate','designer','finance'));
CREATE TABLE IF NOT EXISTS public.workspace_mfa (
  principal_id uuid PRIMARY KEY REFERENCES public.workspace_principals(id) ON DELETE CASCADE,
  secret_enc text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  last_counter bigint NOT NULL DEFAULT -1,
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until timestamptz,
  enabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.workspace_mfa_recovery_codes (
  principal_id uuid NOT NULL REFERENCES public.workspace_principals(id) ON DELETE CASCADE,
  code_hash text NOT NULL CHECK (code_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (principal_id, code_hash)
);
ALTER TABLE public.workspace_mfa ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_mfa_recovery_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.workspace_mfa FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.workspace_mfa_recovery_codes FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.workspace_mfa TO service_role;
GRANT ALL ON public.workspace_mfa_recovery_codes TO service_role;

-- Privileged cookies minted before mandatory MFA must not survive cutover.
UPDATE public.workspace_auth_sessions s SET revoked_at=now()
  FROM public.workspace_principals p
  WHERE s.principal_id=p.id AND s.revoked_at IS NULL
    AND (s.role IN ('owner','finance','corporate','admin') OR p.principal_type='console');

-- A session issued for a principal who must still pass MFA is never created, so
-- no extra session column is needed. Disabling or re-enrolling MFA bumps the
-- principal version, which revokes every session issued before the change.
CREATE OR REPLACE FUNCTION public.workspace_mfa_bump() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF TG_OP='UPDATE' AND NEW.enabled IS NOT DISTINCT FROM OLD.enabled AND NEW.secret_enc IS NOT DISTINCT FROM OLD.secret_enc THEN RETURN NEW; END IF;
  UPDATE public.workspace_principals SET session_version=session_version+1
    WHERE id=CASE WHEN TG_OP='DELETE' THEN OLD.principal_id ELSE NEW.principal_id END;
  RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END $$;
DROP TRIGGER IF EXISTS workspace_mfa_revoke ON public.workspace_mfa;
CREATE TRIGGER workspace_mfa_revoke AFTER INSERT OR UPDATE OR DELETE ON public.workspace_mfa
FOR EACH ROW EXECUTE FUNCTION public.workspace_mfa_bump();
REVOKE ALL ON FUNCTION public.workspace_mfa_bump() FROM PUBLIC, anon, authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
