// PostgreSQL access for the hosted server. The only module that opens connections.
import fs from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import pg from 'pg';

// The database setup accepts servers from min_server_version up to its own version.
export const SERVER_VERSION = 1;
const CONNECT_MS = 3000, ANSWER_MS = 5000, REQUEST_MS = 9000, READY_MS = 60000, CLOCK_MS = 10000;
const localHosts = ['localhost', '127.0.0.1', 'postgres'];

// The only statements this server can send, with their number of arguments.
const functions = { session_create: 10, session_get: 5, session_remove: 4, command_claim: 16, command_poll: 4,
  command_cancel: 5, command_finish: 15, rate_take: 5, usage_read: 3, activity_touch: 3,
  run_create: 12, run_end: 5, run_seal: 6 };
const statement = (name, count) => `select bibref.${name}(${Array.from({ length: count }, (_, i) => `$${i + 1}`)}) as result`;

// Callers see one error without address, query or database text.
const unavailable = () => Object.assign(new Error('storage_unavailable'), { code: 'storage_unavailable' });

export function connectionOptions(env) {
  let url;
  try { url = new URL(env.BIBREF_DATABASE_URL); } catch { return null; }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.username) return null;
  // Options in the address could weaken encryption or redirect the connection.
  if (url.search || url.hash) return null;
  const local = localHosts.includes(url.hostname);
  if (local && env.VERCEL) return null;
  try {
    return { host: url.hostname, port: Number(url.port) || 5432, database: decodeURIComponent(url.pathname.slice(1)),
      user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
      ssl: local ? false : { rejectUnauthorized: true, minVersion: 'TLSv1.2',
        ca: fs.readFileSync(new URL('./certs/supabase-root-2021.crt', import.meta.url), 'utf8') },
      max: 4, connectionTimeoutMillis: CONNECT_MS, idleTimeoutMillis: 10000, allowExitOnIdle: true };
  } catch { return null; }
}

// Storage calls made before a request is answered, or before a command starts, share one
// time allowance, so that several slow calls cannot add up.
const requests = new AsyncLocalStorage();
export const withStorageBudget = (next, ms = REQUEST_MS) => requests.run({ left: ms }, next);
export const endStorageBudget = () => { const budget = requests.getStore(); if (budget) budget.left = Infinity; };

export function connectDatabase(env = process.env) {
  const options = connectionOptions(env);
  const pool = options && new pg.Pool(options);
  // A dropped idle connection is replaced on the next request.
  pool?.on('error', () => {});
  let readyAt = -Infinity, checking, closing;

  // pool.query discards a connection after any error, so a late answer is never reused.
  const query = async (text, values) => (await pool.query({ text, values, query_timeout: ANSWER_MS })).rows[0].result;
  async function checkReady() {
    const before = Date.now(), setup = await query('select bibref.ready() as result', []), after = Date.now();
    if (!setup || setup.minServerVersion > SERVER_VERSION || setup.version < SERVER_VERSION ||
        setup.now < before - CLOCK_MS || setup.now > after + CLOCK_MS) throw unavailable();
    readyAt = performance.now();
  }
  async function call(name, values) {
    if (performance.now() - readyAt > READY_MS) {
      // Simultaneous requests share one check. A failure is not remembered.
      checking ||= checkReady().finally(() => { checking = undefined; });
      await checking;
    }
    return query(statement(name, functions[name]), values);
  }

  async function run(name, values = []) {
    if (!Object.hasOwn(functions, name) || values.length !== functions[name]) throw new Error('unknown_storage_call');
    if (!pool || closing) throw unavailable();
    const budget = requests.getStore(), left = budget?.left ?? Infinity, started = performance.now();
    if (left <= 0) throw unavailable();
    let timer;
    try {
      // Never repeated: after a lost answer the caller must treat the outcome as unknown.
      const work = call(name, values);
      if (left === Infinity) return await work;
      return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(unavailable()), left); })]);
    } catch { throw unavailable(); }
    finally {
      clearTimeout(timer);
      if (budget) budget.left -= performance.now() - started;
    }
  }
  run.close = () => (closing ||= pool ? pool.end() : Promise.resolve());
  return run;
}
