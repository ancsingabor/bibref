// Applies the database setup to local and test databases only. The shared project is
// never set up with this tool: its maintainer runs the SQL files there.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

const refuse = reason => { throw new Error(`Refusing to use this database: ${reason}`); };

// Checked before connecting. Messages never contain the address.
export function guardAddress(address) {
  let url;
  try { url = new URL(address); } catch { refuse('no valid address was given'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) refuse('it is not PostgreSQL');
  if (url.search || url.hash) refuse('options in the address are not allowed');
  const name = url.pathname.slice(1), local = name === 'bibref_local';
  if (!['localhost', '127.0.0.1'].includes(url.hostname) && !(local && url.hostname === 'postgres')) refuse('it is not local');
  if (!local && !/^bibref_test_[0-9a-f]{16}$/.test(name)) refuse('its name is not a recognized local or test name');
  return url;
}

// Checked before changing anything.
export async function guardContent(client) {
  const { rows } = await client.query(`select exists (select from pg_catalog.pg_namespace
      where nspname !~ '^pg_' and nspname not in ('information_schema', 'public', 'bibref'))
    or exists (select from pg_catalog.pg_class where relnamespace = 'public'::regnamespace) as foreign_content`);
  if (rows[0].foreign_content) refuse('it contains something other than bibref');
}

export const sql = name => fs.readFileSync(new URL(name, import.meta.url), 'utf8');
export const as = (url, user) => { const next = new URL(url); next.username = user; next.password = ''; return next.href; };
export async function connected(address, work) {
  const client = new pg.Client({ connectionString: address, connectionTimeoutMillis: 5000 });
  await client.connect();
  try { return await work(client); } finally { await client.end(); }
}

// Runs the setup with an account limited like Supabase's "postgres": not a superuser, but
// allowed to create roles and owner of the database. Local servers use trust
// authentication and are not reachable from outside, so no password is involved.
export async function setupAccount(url) {
  await connected(url.href, async client => {
    await client.query(`do $$ begin
      if not exists (select from pg_catalog.pg_roles where rolname = 'bibref_setup') then
        create role bibref_setup login createrole bypassrls;
      end if; end $$`);
    await client.query(`alter database ${url.pathname.slice(1)} owner to bibref_setup`);
  });
  return as(url, 'bibref_setup');
}

export async function setupLocal(address) {
  const url = guardAddress(address);
  await connected(url.href, guardContent);
  await connected(await setupAccount(url), client => client.query(sql('001-storage.sql')));
  return as(url, 'bibref_server_login');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await setupLocal(process.env.LOCAL_DATABASE_URL);
  console.log(JSON.stringify({ event: 'local_database_ready' }));
}
