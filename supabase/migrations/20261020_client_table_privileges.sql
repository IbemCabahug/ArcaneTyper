-- Narrow privilege hardening. Run as postgres/table owner in SQL Editor.
-- Before applying, export supabase/checks/client_table_privileges.sql results.
-- This changes privileges, NOT data, RLS, triggers, function bodies or Auth.
-- RESTRICT is intentional: never cascade changes to unknown dependent grants.
-- No default-privilege changes: future tables need their own grant review.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

REVOKE TRUNCATE, TRIGGER
ON TABLE public.leaderboard, public.profiles, public.run_history
FROM PUBLIC, anon, authenticated
RESTRICT;

-- Validate EFFECTIVE privileges, including inherited grants. If another role
-- still supplies access, abort this transaction; investigate that grant source.
DO $audit$
DECLARE
    client_role text;
    table_name text;
BEGIN
    FOREACH client_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        FOREACH table_name IN ARRAY ARRAY['leaderboard', 'profiles', 'run_history'] LOOP
            IF has_table_privilege(client_role, format('public.%I', table_name), 'TRUNCATE')
               OR has_table_privilege(client_role, format('public.%I', table_name), 'TRIGGER') THEN
                RAISE EXCEPTION
                    'Hardening aborted: % retains TRUNCATE or TRIGGER on public.% through another grant source',
                    client_role, table_name;
            END IF;
        END LOOP;
    END LOOP;
END;
$audit$;

COMMIT;

-- AFTER: rerun supabase/checks/client_table_privileges.sql and compare exports.
-- If any statement errors, do not run COMMIT separately. ROLLBACK the failed
-- transaction before retrying. No production changes are made by adding this file.
-- Rollback guidance: use the saved BEFORE ACL to restore only the exact removed
-- TRUNCATE/TRIGGER grants and grant options to the original recipients. Never
-- blindly GRANT ALL, restore PUBLIC access, or grant with CASCADE as a workaround.