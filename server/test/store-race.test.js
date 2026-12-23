// Two server instances with separate connections decide at the same moment.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initialState } from '../store.js';
import { PythonStore } from '../python-store.js';
import { testStore, instance, admin, expireLease, closeDatabase } from './support/database.js';

const second = instance();
after(async () => { await second.run.close(); await closeDatabase(); });
const N = 60;
function pair(config = {}) {
  const a = testStore({ commandMs: 1000, dailyMs: 1000000, ...config });
  const b = Object.assign(Object.create(Object.getPrototypeOf(a)), a, { run: second.run });
  return [a, b];
}
const record = (job, status = 'completed') => ({ requestId: job.requestId, command: job.command, status, durationMs: 100, events: [] });
const together = work => Promise.allSettled(Array.from({ length: N }, (_, i) => work(i)));
function outcomes(results) {
  const counts = {};
  for (const r of results) {
    const key = r.status === 'fulfilled' ? r.value?.status || 'ok' : r.reason.code;
    counts[key] = (counts[key] || 0) + 1;
  }
  assert.equal(counts.storage_unavailable, undefined, 'no deadlock or timeout'); return counts;
}

test('one request sent many times is accepted once', async () => {
  const s = pair(), owner = randomUUID(), session = await s[0].create(owner, 'v1'), id = randomUUID();
  const claims = await together(i => s[i % 2].claim(session.id, owner, 0, id, 'help', 'v1'));
  assert.deepEqual(outcomes(claims), { accepted: 1, running: N - 1 });
  const { session: saved, job } = claims.find(c => c.value.status === 'accepted').value;
  const finishes = outcomes(await together(i => s[i % 2].finish(session.id, saved, job, record(job), initialState())));
  assert.deepEqual(finishes, { ok: 1, lease_lost: N - 1 });
  const after = await s[1].get(session.id, owner);
  assert.equal(after.session.revision, 1); assert.equal(after.session.history.length, 1);
  assert.equal((await s[0].usage()).consumedMs, 100, 'unused time is returned once');
});

test('different requests for one session: one runs', async () => {
  const s = pair({ concurrency: N }), owner = randomUUID(), session = await s[0].create(owner, 'v1');
  assert.deepEqual(outcomes(await together(i => s[i % 2].claim(session.id, owner, 0, randomUUID(), 'help', 'v1'))), { accepted: 1, busy: N - 1 });
});

test('two global slots are never exceeded', async () => {
  const s = pair(), owner = randomUUID();
  const sessions = await Promise.all(Array.from({ length: N }, (_, i) => s[i % 2].create(owner, 'v1')));
  assert.deepEqual(outcomes(await together(i => s[i % 2].claim(sessions[i].id, owner, 0, randomUUID(), 'help', 'v1'))), { accepted: 2, capacity: N - 2 });
  assert.equal((await s[0].usage()).occupiedSlots, 2);
});

test('the last daily time is given out exactly once', async () => {
  const s = pair({ concurrency: N, dailyMs: 5999 }), owner = randomUUID();
  const sessions = await Promise.all(Array.from({ length: N }, (_, i) => s[i % 2].create(owner, 'v1')));
  assert.deepEqual(outcomes(await together(i => s[i % 2].claim(sessions[i].id, owner, 0, randomUUID(), 'help', 'v1'))), { accepted: 5, daily_budget: N - 5 });
  assert.equal((await s[1].usage()).reservedMs, 5000);
});

test('session capacity is never exceeded, including Python runs', async () => {
  const s = pair({ storageBytes: 10 * 2304 * 1024 }), owner = randomUUID(), parent = await s[0].create(owner, 'v1');
  const python = s.map(store => new PythonStore(store));
  const results = await together(i => i % 3 ? s[i % 2].create(owner, 'v1') : python[i % 2].createRun(parent.id, owner, 0, 'v1'));
  outcomes(results);
  const [{ count }] = await admin('select count(*) from bibref.session where scope = $1', [s[0].global]);
  assert.equal(Number(count), 10); assert.equal(results.filter(r => r.status === 'fulfilled').length, 9);
});

test('the last capacity slot goes to one of many new sessions', async () => {
  for (let round = 0; round < 20; round++) {
    const s = pair({ storageBytes: 3 * 2304 * 1024 }), owner = randomUUID();
    await s[0].create(owner, 'v1'); await s[1].create(owner, 'v1');
    assert.deepEqual(outcomes(await together(i => s[i % 2].create(owner, 'v1'))), { ok: 1, storage_full: N - 1 });
  }
});

test('one session has at most one active Python run', async () => {
  const s = pair().map(store => new PythonStore(store)), owner = randomUUID(), parent = await s[0].parent.create(owner, 'v1');
  assert.deepEqual(outcomes(await together(i => s[i % 2].createRun(parent.id, owner, 0, 'v1'))), { ok: 1, busy: N - 1 });
});

test('rate windows count every simultaneous request', async () => {
  const s = pair({ sessionRate: 100, sessionIpRate: 7 });
  assert.deepEqual(outcomes(await together(i => s[i % 2].rate(`owner-${i % 9}`, 'sessions', 'network'))), { ok: 7, rate_limit: N - 7 });
});

test('accepting, finishing, cancelling and recovering at once keeps one consistent history', async () => {
  const s = pair(), owner = randomUUID(), session = await s[0].create(owner, 'v1');
  for (let round = 0; round < 6; round++) {
    const { session: saved, job } = await s[0].claim(session.id, owner, round, randomUUID(), 'help', 'v1');
    const expired = round % 2 === 1;
    if (expired) await expireLease(s[0], session.id);
    const work = [store => store.finish(session.id, saved, job, record(job), initialState()),
      store => store.cancel(session.id, owner, job.requestId), store => store.get(session.id, owner),
      store => store.claim(session.id, owner, round, job.requestId, 'help', 'v1'), store => store.poll(session.id, job),
      () => admin('select bibref.cleanup()')];
    outcomes(await together(i => work[i % work.length](s[i % 2])));
    if ((await s[0].get(session.id, owner)).active) await s[0].finish(session.id, saved, job, record(job, 'failed'), null);
    const now = (await s[1].get(session.id, owner)).session;
    assert.equal(now.revision, round + 1); assert.equal(now.history.length, round + 1);
    assert.equal(now.history.filter(h => h.requestId === job.requestId).length, 1);
    if (expired) assert.equal(now.history.at(-1).code, 'interrupted');
  }
  const usage = await s[0].usage();
  assert.equal(usage.occupiedSlots, 0); assert.equal(usage.consumedMs, 3 * 100 + 3 * 1000);
});
