// Checks the border between bibref and other applications, using its own PostgreSQL server:
// roles are shared by all databases of a server, and undoing the setup must remove them.
// Usage: BOUNDARY_DATABASE_URL=postgres://postgres@127.0.0.1:PORT/bibref_test_<16 hex> node database-boundary.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { guardAddress, guardContent, setupAccount, connected, as, sql } from '../db/local.js';
import { connectDatabase } from '../database.js';
import { Store } from '../store.js';

const url = guardAddress(process.env.BOUNDARY_DATABASE_URL);
const admin = new pg.Client(url.href); await admin.connect();
const rows = async (text, values) => (await admin.query(text, values)).rows;
await guardContent(admin);
assert.deepEqual(await rows("select 1 from pg_roles where rolname ~ '^bibref_'"), [], 'Use a fresh database server');

// A stand-in for Supabase with another application, its rights, history and scheduled job.
await admin.query(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create role other_login login;
  create schema other_application;
  create table other_application.customers (id int primary key, secret text);
  insert into other_application.customers values (1, 'OTHER_APPLICATION_SECRET');
  create function other_application.read_all() returns setof other_application.customers
    language sql security definer as 'select * from other_application.customers';
  revoke execute on function other_application.read_all() from public;
  grant usage on schema other_application to other_login, authenticated;
  grant select on other_application.customers to other_login;
  create schema supabase_migrations;
  create table supabase_migrations.schema_migrations (version text primary key, name text);
  insert into supabase_migrations.schema_migrations values ('20260101000000', 'other_application');
  -- Open to every login, as on Supabase.
  create schema net; grant usage on schema net to public;
  create table net.http_request_queue (id int); grant all on net.http_request_queue to public;
  -- Same interface as pg_cron; the real scheduler is checked at rollout.
  create schema cron; create table cron.job (jobid bigserial primary key, jobname text unique, schedule text, command text, username text default session_user);
  insert into cron.job (jobname, schedule, command, username) values ('other-job', '* * * * *', 'select 1', 'other');
  create function cron.schedule(n text, s text, c text) returns bigint language sql security definer as
    $f$ insert into cron.job (jobname, schedule, command) values (n, s, c)
      on conflict (jobname) do update set schedule = s, command = c returning jobid $f$;
  create function cron.unschedule(i bigint) returns boolean language sql security definer as
    $f$ delete from cron.job where jobid = i returning true $f$;`);
const setup = await setupAccount(url);
await admin.query('grant usage on schema cron to bibref_setup; grant select on cron.job to bibref_setup');

// Everything outside bibref: schemas, objects, rights, roles, settings and contents.
const outside = async () => (await rows(`select json_build_object(
  'schemas', (select json_agg(json_build_array(nspname, nspowner::regrole::text, nspacl::text) order by nspname) from pg_namespace where nspname !~ '^(pg_|bibref$)'),
  'relations', (select json_agg(json_build_array(oid::regclass::text, relkind, relowner::regrole::text, relacl::text, relrowsecurity) order by oid) from pg_class
    where relnamespace not in (select oid from pg_namespace where nspname ~ '^pg_' or nspname in ('bibref', 'information_schema'))),
  'functions', (select json_agg(json_build_array(oid::regprocedure::text, proowner::regrole::text, proacl::text, md5(prosrc)) order by oid) from pg_proc
    where pronamespace not in (select oid from pg_namespace where nspname ~ '^pg_' or nspname in ('bibref', 'information_schema'))),
  'roles', (select json_agg(to_jsonb(r) - 'rolpassword' order by rolname) from pg_roles r where rolname !~ '^(pg_|bibref_)'),
  'memberships', (select json_agg(json_build_array(roleid::regrole::text, member::regrole::text) order by oid) from pg_auth_members
    where roleid::regrole::text !~ '^bibref_' and member::regrole::text !~ '^bibref_'),
  'defaults', (select json_agg(to_jsonb(d)) from pg_default_acl d where defaclrole::regrole::text !~ '^bibref_'),
  'customers', (select json_agg(c) from other_application.customers c),
  'history', (select json_agg(m) from supabase_migrations.schema_migrations m),
  'jobs', (select json_agg(j) from cron.job j where jobname <> 'bibref-cleanup')) as state`))[0].state;
const apply = (...names) => connected(setup, async client => { for (const name of names) await client.query(sql(name)); });
const before = await outside();

await apply('001-storage.sql', 'schedule.sql');
assert.deepEqual(await outside(), before, 'applying changes nothing outside bibref');
const login = as(url, 'bibref_server_login'), store = new Store(connectDatabase({ BIBREF_DATABASE_URL: login }), { prefix: 'boundary' });
const owner = randomUUID(), session = await store.create(owner, 'v1');
await apply('001-storage.sql', 'schedule.sql');
assert.deepEqual(await outside(), before, 'repeating changes nothing outside bibref');
assert.equal((await store.get(session.id, owner)).session.id, session.id, 'repeating keeps bibref data');
assert.equal((await rows("select 1 from cron.job where jobname = 'bibref-cleanup'")).length, 1, 'one job');

// The scheduled command works for the account that scheduled it.
const [{ command, username }] = await rows("select command, username from cron.job where jobname = 'bibref-cleanup'");
assert.equal(username, 'bibref_setup'); await connected(setup, client => client.query(command));

const denied = (address, statements, role) => connected(address, async client => {
  if (role) await client.query(`set role ${role}`);
  for (const statement of statements) await assert.rejects(client.query(statement), error => {
    assert.equal(error.code, '42501', `${statement}: ${error.message}`); return true;
  }, statement);
});
const tables = (await rows("select oid::regclass::text as name from pg_class where relnamespace = 'bibref'::regnamespace and relkind = 'r'")).map(r => r.name);
assert.equal(tables.length, 8);
await denied(login, [
  ...tables.flatMap(name => [`select * from ${name}`, `delete from ${name}`]), `insert into bibref.limit_scope values ('x')`,
  'select bibref.cleanup()', `select bibref.lock_scope('x')`, `select bibref.recover('a', 'b', 1)`, `select bibref.trim_history('a', 'b', 1, 1)`,
  'create table bibref.mine (id int)', 'create schema mine', 'create table public.mine (id int)', 'drop schema bibref cascade',
  'alter function bibref.ready() security invoker', 'create role mine', 'alter role other_login password null', 'grant bibref_owner to bibref_server_login',
  'set role bibref_owner', 'set role bibref_runtime', 'set role other_login', 'set role service_role',
  'select * from other_application.customers', 'select other_application.read_all()', 'select * from supabase_migrations.schema_migrations',
  'select * from cron.job', `select cron.schedule('a', 'b', 'c')`,
]);
// Approved exception: Supabase opens "net" to every login. No bibref function uses it.
await connected(login, client => client.query('select * from net.http_request_queue'));
const functions = await rows("select proname, prosrc, prosecdef, proconfig, proowner::regrole::text as owner, proacl::text from pg_proc where pronamespace = 'bibref'::regnamespace");
assert.equal(functions.length, 20);
for (const f of functions) {
  assert.doesNotMatch(f.prosrc, /\bnet\.|\bexecute\b/i, `${f.proname} uses neither net nor built SQL`);
  assert.ok(f.prosecdef && f.owner === 'bibref_owner'); assert.deepEqual(f.proconfig, ['search_path=""']);
  assert.doesNotMatch(f.proacl, /[{,]=X/, `${f.proname} is not public`);
}
for (const role of ['anon', 'authenticated', 'service_role', 'other_login']) {
  await denied(url.href, [...tables.map(name => `select * from ${name}`), 'select bibref.ready()', `select bibref.usage_read('x', '2026-01-01', 1)`], role);
}
const roles = await rows("select rolname, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolreplication, rolcanlogin, rolconnlimit from pg_roles where rolname in ('bibref_owner', 'bibref_runtime', 'bibref_server_login') order by 1");
for (const r of roles) {
  assert.ok(!(r.rolsuper || r.rolcreaterole || r.rolcreatedb || r.rolbypassrls || r.rolreplication));
  assert.equal(r.rolcanlogin, r.rolname === 'bibref_server_login');
}
assert.equal(roles.find(r => r.rolcanlogin).rolconnlimit, 10);
assert.deepEqual(await rows("select rolpassword from pg_authid where rolname = 'bibref_server_login'"), [{ rolpassword: null }]);

// Defaults of the login, and the hard connection limit.
await connected(login, async client => {
  const settings = {};
  for (const name of ['statement_timeout', 'lock_timeout', 'idle_in_transaction_session_timeout']) settings[name] = (await client.query(`show ${name}`)).rows[0][name];
  assert.deepEqual(settings, { statement_timeout: '4s', lock_timeout: '2s', idle_in_transaction_session_timeout: '5s' });
});
await store.run.close();
const held = [];
try {
  for (let i = 0; i < 10; i++) { const client = new pg.Client(login); await client.connect(); held.push(client); }
  const extra = new pg.Client(login);
  await assert.rejects(extra.connect(), { code: '53300' }, 'the 11th connection is refused');
  await rows('select 1');
} finally { await Promise.all(held.map(client => client.end())); }

// Undo stops when something outside depends on bibref, and never removes it.
await admin.query('create view other_application.dependent as select version from bibref.setup');
await assert.rejects(apply('001-storage.undo.sql'), { code: '2BP01' });
assert.equal((await rows('select version from bibref.setup')).length, 1, 'a refused undo changes nothing');
await admin.query('drop view other_application.dependent');
await apply('schedule.undo.sql', 'schedule.undo.sql', '001-storage.undo.sql');
assert.deepEqual(await outside(), before, 'undoing changes nothing outside bibref');
assert.deepEqual(await rows("select nspname from pg_namespace where nspname = 'bibref' union all select rolname from pg_roles where rolname in ('bibref_owner', 'bibref_runtime', 'bibref_server_login') union all select jobname from cron.job where jobname = 'bibref-cleanup'"), []);
// The whole cycle can start again.
await apply('001-storage.sql', 'schedule.sql', 'schedule.undo.sql', '001-storage.undo.sql');
assert.deepEqual(await outside(), before);
await admin.end();
console.log('Database boundary checks passed: apply, repeat, undo, refusals both ways, approved net exception, scheduled job, connection limit.');
