import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Offline source guard only. Does NOT execute SQL or prove production state.
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const sqlOnly = source => source.replace(/--[^\n]*/g, '').trim();
const migration = sqlOnly(read('supabase/migrations/20261020_client_table_privileges.sql'));
const checks = sqlOnly(read('supabase/checks/client_table_privileges.sql'));
const tests = [
    ['explicit transaction', /^BEGIN;/.test(migration) && /COMMIT;$/.test(migration)],
    ['only targeted revoke', (migration.match(/\bREVOKE\b/g) || []).length === 1 &&
        /REVOKE TRUNCATE, TRIGGER\s+ON TABLE public\.leaderboard, public\.profiles, public\.run_history\s+FROM PUBLIC, anon, authenticated\s+RESTRICT;/.test(migration)],
    ['no data/schema changes or grants', !/\b(GRANT|ALTER|CREATE|DROP|INSERT|UPDATE|DELETE|TRUNCATE TABLE)\b/.test(migration)],
    ['bounded lock and statement waits', /SET LOCAL lock_timeout = '5s'/.test(migration) && /SET LOCAL statement_timeout = '30s'/.test(migration)],
    ['both client roles checked', migration.includes("ARRAY['anon', 'authenticated']")],
    ['all three tables checked', migration.includes("ARRAY['leaderboard', 'profiles', 'run_history']")],
    ['effective privilege checks and fail-closed exception',
        /has_table_privilege\([^\n]+ 'TRUNCATE'\)/.test(migration) &&
        /has_table_privilege\([^\n]+ 'TRIGGER'\)/.test(migration) && migration.includes('RAISE EXCEPTION')],
    ['read-only inspection transaction', /^BEGIN TRANSACTION READ ONLY;/.test(checks) && /ROLLBACK;$/.test(checks)],
    ['snapshot captures grantor and grant options', checks.includes('aclexplode(') && checks.includes('a.grantor') && checks.includes('a.is_grantable')],
    ['inspection includes effective rights and missing-object flags', checks.includes('has_table_privilege(') && checks.includes('AS role_exists') && checks.includes('AS table_exists')],
    ['inspection contains no mutation statements', !/\b(REVOKE|GRANT|DO|ALTER|CREATE|DROP|INSERT|UPDATE|DELETE)\b/.test(checks.replace(/'(?:''|[^'])*'/g, "''"))],
];
for (const [name, ok] of tests) {
    assert.ok(ok, name);
    console.log(`PASS ${name}`);
}
const pkg = JSON.parse(read('package.json'));
assert.equal(pkg.scripts['verify:db-privileges'], 'node scripts/verify-client-table-privileges.mjs');
assert.ok(`${pkg.scripts.preverify} ${pkg.scripts.verify}`.includes('npm run verify:db-privileges'));
console.log(`All ${tests.length + 2} privilege migration source checks passed (not a database execution test).`);