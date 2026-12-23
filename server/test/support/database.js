// Fixtures for the disposable test database named by TEST_DATABASE_URL.
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import pg from 'pg';
import { setupLocal, guardAddress } from '../../db/local.js';
import { connectDatabase } from '../../database.js';
import { Store } from '../../store.js';

const address = guardAddress(process.env.TEST_DATABASE_URL).href;
export const loginUrl = await setupLocal(address);

// One connection pool per test process, using the restricted login. Extra pools stand for
// further server instances and must be closed by the test that opens them.
const run = connectDatabase({ BIBREF_DATABASE_URL: loginUrl });
export const instance = config => new Store(connectDatabase({ BIBREF_DATABASE_URL: loginUrl }), config);
const prefix = () => `test:${randomUUID()}`;
export function testStore(config = {}) {
  const ns = prefix();
  return new Store(run, { prefix: ns, global: `${ns}:limits`, ...config });
}

// Direct access for inspection and for moving timestamps. The server never has this.
const pool = new pg.Pool({ connectionString: address, max: 2, allowExitOnIdle: true });
export const admin = async (text, values = []) => (await pool.query(text, values)).rows;
export const closeDatabase = async () => { await run.close(); await pool.end(); };

export const savedSession = async (store, id) => (await admin(
  'select * from bibref.session where space = $1 and id = $2', [store.prefix, id]))[0];
export const change = (store, id, assignments) => admin(
  `update bibref.session set ${assignments} where space = $1 and id = $2`, [store.prefix, id]);
export const expireLease = (store, id) => admin(
  'update bibref.lease set expires_at = $3 where space = $1 and session_id = $2', [store.prefix, id, Date.now() - 1]);

// Everything saved for a session. Expiry is left out because reading extends it.
export async function snapshot(store, id) {
  const [row] = await admin(`select
    (select to_jsonb(s) - 'expires_at' from bibref.session s where s.space = $1 and s.id = $2) as session,
    (select jsonb_agg(to_jsonb(r) order by r.revision) from bibref.command_record r where r.space = $1 and r.session_id = $2) as records,
    (select to_jsonb(l) from bibref.lease l where l.space = $1 and l.session_id = $2) as lease`, [store.prefix, id]);
  return row;
}

// Runs work while another connection holds the locks taken by a statement.
export async function holding(text, values, work) {
  const client = await pool.connect();
  try { await client.query('begin'); await client.query(text, values); return await work(); }
  finally { await client.query('rollback'); client.release(); }
}

// A second address for the same database whose connections can be disturbed. fault is
// null, 'refuse', 'silent', or { call, lose: 'request' | 'answer' | 'nothing', delay }.
export async function faultyDatabase() {
  const target = new URL(loginUrl), sockets = new Set(), state = { fault: null, seen: [] };
  const server = net.createServer(client => {
    if (state.fault === 'refuse') return client.destroy();
    const upstream = net.connect(Number(target.port) || 5432, target.hostname);
    const drop = () => { client.destroy(); upstream.destroy(); };
    sockets.add(client).add(upstream);
    let loseAnswer = false, delay = 0;
    for (const socket of [client, upstream]) { socket.on('error', drop); socket.on('close', drop); }
    client.on('data', data => {
      const call = data.toString('latin1').match(/bibref\.(\w+)\(/)?.[1], fault = state.fault;
      if (call) state.seen.push(call);
      if (fault === 'silent') return;
      if (fault?.call && (fault.call === call || fault.call === '*')) {
        if (fault.lose === 'request') return drop();
        loseAnswer = fault.lose === 'answer'; delay = fault.delay || 0;
      }
      upstream.write(data);
    });
    upstream.on('data', data => {
      if (loseAnswer) return drop();
      if (delay) setTimeout(() => client.write(data), delay); else client.write(data);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = new URL(loginUrl); url.port = server.address().port;
  return Object.assign(state, { url: url.href, disconnect: () => { for (const s of sockets) s.destroy(); },
    close: async () => { for (const s of sockets) s.destroy(); await new Promise(resolve => server.close(resolve)); } });
}
