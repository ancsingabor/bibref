// Storage is interrupted before acceptance, during a run and while saving.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { createApp } from '../app.js';
import { Store } from '../store.js';
import { connectDatabase, withStorageBudget } from '../database.js';
import { testStore, admin, expireLease, faultyDatabase, loginUrl, closeDatabase } from './support/database.js';

after(closeDatabase);
const frames = text => text.trim().split('\n\n').map(x => JSON.parse(x.slice(6)));

// An application whose storage connection can be disturbed, plus an undisturbed view.
async function fixture(t, runner = async ({ state }) => ({ ok: true, state: { ...state, text: ['new', ''] }, closed: false })) {
  const db = await faultyDatabase(), healthy = testStore({ commandMs: 5000, requestRate: 1000 });
  const store = new Store(connectDatabase({ BIBREF_DATABASE_URL: db.url }), { ...healthy.config, prefix: healthy.prefix, global: healthy.global });
  const starts = [], logs = [];
  const app = createApp({ store, manifest: { engineVersion: 'v1', vocabulary: [], modules: ['HunRUF'] }, secret: 'x'.repeat(48),
    pollMs: 20, disconnectMs: 20, log: line => logs.push(line), runner: (...args) => { starts.push(args[0].command); return runner(...args); } });
  const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.on('listening', r));
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); await store.run.close(); await db.close(); });
  const base = `http://127.0.0.1:${server.address().port}`; let cookie;
  const request = async (url, method = 'GET', body) => {
    const response = await fetch(base + url, { method, headers: { Origin: base, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: body && JSON.stringify(body) });
    cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie; return response;
  };
  const session = await (await request('/api/sessions', 'POST', {})).json();
  const root = `/api/sessions/${session.id}`;
  const submit = (requestId = randomUUID(), revision = 0) => request(`${root}/commands`, 'POST', { requestId, revision, command: 'PRIVATE_COMMAND' });
  const saved = async () => (await request(root)).json();
  return { db, store, healthy, request, session, root, submit, saved, starts, logs };
}
const unavailable = async response => {
  assert.equal(response.status, 503);
  const text = await response.text(); assert.equal(JSON.parse(text).code, 'storage_unavailable');
  assert.doesNotMatch(text, /127\.0\.0\.1|bibref_server_login|select|PRIVATE/);
};

test('refused connections: a clear error, no start, recovery without restart', async t => {
  const f = await fixture(t);
  f.db.fault = 'refuse'; f.db.disconnect();
  await unavailable(await f.submit()); assert.deepEqual(f.starts, []);
  assert.equal((await f.request('/')).status, 200, 'the page itself still loads');
  f.db.fault = null;
  const done = frames(await (await f.submit()).text()).at(-1);
  assert.equal(done.type, 'completed'); assert.equal(f.starts.length, 1);
});

test('errors arrive within 10 seconds', { concurrency: true }, async t => {
  const cases = { 'no answer at all': 'silent', 'every call is slow': { call: '*', lose: 'nothing', delay: 2500 } };
  await Promise.all(Object.entries(cases).map(([name, fault]) => t.test(name, async t => {
    const f = await fixture(t);
    f.db.fault = fault;
    // This route needs five storage calls before its command could start.
    const started = performance.now(), path = fault === 'silent' ? 'commands' : 'context';
    const response = path === 'commands' ? await f.submit() : await f.request(`${f.root}/context`, 'POST', { book: 'Isaiah', verse: '7:14' });
    assert.ok(performance.now() - started < 10000);
    await unavailable(response); assert.deepEqual(f.starts, []);
  })));
});

test('slow calls before an answer share one time allowance', async t => {
  const f = await fixture(t);
  f.db.fault = { call: '*', lose: 'nothing', delay: 120 };
  const started = performance.now(); let calls = 0;
  await assert.rejects(withStorageBudget(async () => { for (; calls < 20; calls++) await f.store.usage(); }, 400), { code: 'storage_unavailable' });
  assert.ok(calls >= 2 && calls <= 3); assert.ok(performance.now() - started < 800);
});

test('acceptance lost before it was saved: nothing starts and nothing is reserved', async t => {
  const f = await fixture(t), id = randomUUID();
  f.db.fault = { call: 'command_claim', lose: 'request' };
  await unavailable(await f.submit(id)); assert.deepEqual(f.starts, []);
  f.db.fault = null;
  const usage = await f.healthy.usage(); assert.equal(usage.reservedMs + usage.consumedMs, 0);
  assert.equal((await f.request(`${f.root}/commands/${id}`)).status, 404);
  assert.equal(f.db.seen.filter(x => x === 'command_claim').length, 1, 'never repeated');
});

test('acceptance saved but its answer lost: nothing starts, then it is recorded as interrupted', async t => {
  const f = await fixture(t), id = randomUUID();
  f.db.fault = { call: 'command_claim', lose: 'answer' };
  await unavailable(await f.submit(id)); assert.deepEqual(f.starts, []);
  f.db.fault = null;
  assert.equal(frames(await (await f.submit(id)).text())[0].type, 'running', 'a repeat never starts it');
  assert.equal((await f.submit()).status, 409);
  await expireLease(f.healthy, f.session.id);
  const now = await f.saved();
  assert.equal(now.history.length, 1); assert.equal(now.history[0].code, 'interrupted'); assert.deepEqual(now.state, f.session.state);
  assert.equal(frames(await (await f.submit(id, 1)).text())[0].type, 'recorded');
  assert.deepEqual(f.starts, []);
  assert.equal(frames(await (await f.submit(randomUUID(), 1)).text()).at(-1).type, 'completed');
});

test('storage lost while a command runs: it is stopped and no success is reported', async t => {
  let stopped;
  const f = await fixture(t, (_, { signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => { stopped = signal.reason.code; reject(signal.reason); }, { once: true })));
  const running = await f.submit();
  f.db.fault = 'refuse'; f.db.disconnect();
  const events = frames(await running.text());
  assert.equal(stopped, 'storage_unavailable');
  assert.equal(events.at(-1).type, 'failed'); assert.equal(events.at(-1).code, 'storage_unavailable');
  f.db.fault = null; await expireLease(f.healthy, f.session.id);
  const now = await f.saved();
  assert.deepEqual(now.state, f.session.state); assert.equal(now.history[0].code, 'interrupted'); assert.equal(f.starts.length, 1);
});

for (const [lose, outcome] of [['request', 'interrupted'], ['answer', 'completed']]) {
  test(`saving a result loses its ${lose}: no success is reported and the outcome is found later`, async t => {
    const f = await fixture(t), id = randomUUID();
    f.db.fault = { call: 'command_finish', lose };
    const events = frames(await (await f.submit(id)).text());
    assert.ok(!events.some(e => e.type === 'completed')); assert.equal(events.at(-1).code, 'storage_unavailable');
    assert.equal(f.db.seen.filter(x => x === 'command_finish').length, 1, 'never repeated');
    f.db.fault = null;
    if (lose === 'request') await expireLease(f.healthy, f.session.id);
    const now = await f.saved();
    assert.equal(now.revision, 1); assert.equal(now.history.length, 1);
    assert.equal(now.history[0].code || now.history[0].status, outcome);
    assert.equal(now.state.text[0], lose === 'answer' ? 'new' : '');
    assert.equal(frames(await (await f.submit(id)).text())[0].type, 'recorded');
    assert.equal(f.starts.length, 1);
    assert.doesNotMatch(f.logs.join('\n'), /PRIVATE_COMMAND|127\.0\.0\.1|bibref_server_login/);
  });
}

test('a missing or mismatched setup and a wrong clock deny storage, and are checked again', async t => {
  const f = await fixture(t), fresh = () => {
    const store = new Store(connectDatabase({ BIBREF_DATABASE_URL: f.db.url }), f.healthy.config);
    t.after(() => store.run.close()); return store;
  };
  for (const [version, min] of [[0, 0], [2, 2]]) {
    await admin('update bibref.setup set version = $1, min_server_version = $2', [version, min]);
    const store = fresh();
    try { await assert.rejects(store.usage(), { code: 'storage_unavailable' }); }
    finally { await admin('update bibref.setup set version = 1, min_server_version = 1'); }
    await store.usage();
  }
  await admin('update bibref.setup set version = 2');
  try { await fresh().usage(); } finally { await admin('update bibref.setup set version = 1'); }
  const real = Date.now;
  for (const shift of [-20000, 20000]) {
    t.mock.method(Date, 'now', () => real() + shift);
    const store = fresh(); await assert.rejects(store.usage(), { code: 'storage_unavailable' });
    t.mock.restoreAll(); await store.usage();
  }
});

test('when all connections are in use, requests are refused and recover', async t => {
  const f = await fixture(t), held = [];
  f.db.fault = 'refuse'; f.db.disconnect();
  t.after(() => Promise.all(held.map(c => c.end().catch(() => {}))));
  for (let i = 0; i < 20; i++) {
    const client = new pg.Client(loginUrl); client.on('error', () => {});
    try { await client.connect(); held.push(client); } catch (error) { assert.match(error.message, /too many connections/); break; }
  }
  assert.ok(held.length > 0 && held.length <= 10);
  f.db.fault = null;
  await unavailable(await f.submit()); assert.deepEqual(f.starts, []);
  await Promise.all(held.splice(0).map(c => c.end()));
  assert.equal(frames(await (await f.submit()).text()).at(-1).type, 'completed');
});

test('the real server starts without storage, serves the page and hides details', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bibref-start-'));
  fs.writeFileSync(`${dir}/manifest.json`, JSON.stringify({ engineVersion: 'v1', vocabulary: [], modules: [] }));
  for (const [i, address] of [undefined, 'postgres://user:PRIVATE_PASSWORD@127.0.0.1:1/bibref_local'].entries()) {
    const port = 20000 + Math.floor(Math.random() * 20000), env = { PATH: process.env.PATH, PORT: String(port),
      BIBREF_MANIFEST: `${dir}/manifest.json`, BIBREF_COOKIE_SECRET: 'x'.repeat(48), ...(address ? { BIBREF_DATABASE_URL: address } : {}) };
    const child = spawn(process.execPath, [new URL('../index.js', import.meta.url).pathname], { env });
    let output = ''; for (const s of [child.stdout, child.stderr]) s.on('data', d => { output += d; });
    try {
      for (let n = 0; n < 100 && !output.includes('"ready"'); n++) await new Promise(r => setTimeout(r, 50));
      const page = await fetch(`http://127.0.0.1:${port}/`); assert.equal(page.status, 200, `case ${i}`); assert.match(await page.text(), /<html/i);
      const api = await fetch(`http://127.0.0.1:${port}/api/meta`); await unavailable(api);
      assert.doesNotMatch(output, /PRIVATE_PASSWORD|127\.0\.0\.1/);
    } finally { child.kill(); await new Promise(r => child.on('exit', r)); }
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
