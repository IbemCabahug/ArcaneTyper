-- READ ONLY. Run before and after the migration; export both result sets.
-- No user rows, tokens or secrets. Use postgres/owner to see complete metadata.
BEGIN TRANSACTION READ ONLY;

-- Result 1: ACL snapshot. Preserve grantor, grantee and grant option for rollback.
-- If a recipient has no grant, it has no row here (not an effective-access test).
SELECT
    c.relname AS table_name,
    pg_get_userbyid(a.grantor) AS grantor,
    CASE WHEN a.grantee = 0 THEN 'PUBLIC'
         ELSE pg_get_userbyid(a.grantee)::text END AS grantee,
    a.privilege_type,
    a.is_grantable
FROM pg_class AS c
JOIN pg_namespace AS n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(
    coalesce(c.relacl, acldefault('r', c.relowner))
) AS a
WHERE n.nspname = 'public'
  AND c.relname IN ('leaderboard', 'profiles', 'run_history', 'insert_throttle')
  AND c.relkind IN ('r', 'p')
ORDER BY c.relname, grantee, a.privilege_type, grantor;

-- Result 2: effective rights. LEFT JOIN retains rows for missing tables/roles.
-- Expected: 8 rows; all table_exists/role_exists true; both removed rights false.
-- Other fields should be unchanged between before/after exports.
WITH tables(table_name) AS (
    VALUES ('leaderboard'), ('profiles'), ('run_history'), ('insert_throttle')
), roles(role_name) AS (
    VALUES ('anon'), ('authenticated')
)
SELECT
    roles.role_name,
    tables.table_name,
    r.oid IS NOT NULL AS role_exists,
    c.oid IS NOT NULL AS table_exists,
    c.relrowsecurity AS rls_enabled,
    has_table_privilege(r.oid, c.oid, 'SELECT') AS can_select,
    has_table_privilege(r.oid, c.oid, 'INSERT') AS can_insert,
    has_table_privilege(r.oid, c.oid, 'UPDATE') AS can_update,
    has_table_privilege(r.oid, c.oid, 'DELETE') AS can_delete,
    has_table_privilege(r.oid, c.oid, 'TRUNCATE') AS can_truncate,
    has_table_privilege(r.oid, c.oid, 'TRIGGER') AS can_create_trigger
FROM tables
CROSS JOIN roles
LEFT JOIN pg_roles AS r ON r.rolname = roles.role_name
LEFT JOIN pg_namespace AS n ON n.nspname = 'public'
LEFT JOIN pg_class AS c ON c.relnamespace = n.oid
    AND c.relname = tables.table_name AND c.relkind IN ('r', 'p')
ORDER BY tables.table_name, roles.role_name;

ROLLBACK;