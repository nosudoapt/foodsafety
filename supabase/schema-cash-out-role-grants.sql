-- Step 68: staff and supervisors can complete cash-out drafts; server routes
-- continue to gate approval and configuration to managers.
BEGIN;
UPDATE public.btb_page_permissions
SET edit_roles=ARRAY['staff','supervisor','manager']::text[]
WHERE page='cash-out';
NOTIFY pgrst,'reload schema';
COMMIT;
