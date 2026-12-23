import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initialState } from '../store.js';
import { testStore, instance, admin, holding, change, expireLease, closeDatabase } from './support/database.js';

async function fixture(config = {}) {
  const store = testStore({ commandMs: 10000, dailyMs: 20000, ...config });
  const settings = { ...store.config, prefix: store.prefix, global: store.global };
  const owner = randomUUID(), session = await store.create(owner, 'v1');
  return { store, owner, session, settings };
}
after(closeDatabase);
const record = (job, status = 'completed') => ({ requestId: job.requestId, command: job.command, status,
  durationMs: 20, events: [{ type: 'output', kind: 'text', text: 'OK\n' }] });

test('ownership, state persistence across clients, revisions and completed-request deduplication', async t => {
  const { store, owner, session, settings } = await fixture();
  await assert.rejects(store.get(session.id, randomUUID()), { code: 'not_found' });
  const id = randomUUID();
  const claim = await store.claim(session.id, owner, 0, id, 'latintext1 abc', 'v1');
  const state = { ...initialState(), text: ['abc', ''], textset: [true, false] };
  await store.finish(session.id, claim.session, claim.job, record(claim.job), state);
  const second = instance(settings); t.after(() => second.run.close());
  const restored = await second.get(session.id, owner);
  assert.equal(restored.session.revision, 1); assert.equal(restored.session.state.text[0], 'abc');
  const duplicate = await second.claim(session.id, owner, 0, id, 'latintext1 abc', 'v1');
  assert.equal(duplicate.status, 'recorded');
  await assert.rejects(store.claim(session.id, owner, 0, randomUUID(), 'help', 'v1'), { code: 'stale_revision' });
  await assert.rejects(store.claim(session.id, owner, 1, id, 'different', 'v1'), { code: 'request_id_reused' });
});

test('atomic per-session/global concurrency and cancellation fence', async () => {
  const { store, owner, session } = await fixture({ dailyMs: 40000 });
  const a = await store.claim(session.id, owner, 0, randomUUID(), 'help', 'v1');
  const same = await store.claim(session.id, owner, 0, a.job.requestId, 'help', 'v1'); assert.equal(same.status, 'running');
  await assert.rejects(store.claim(session.id, owner, 0, randomUUID(), 'help', 'v1'), { code: 'busy' });
  const s2 = await store.create(owner, 'v1'), s3 = await store.create(owner, 'v1');
  const b = await store.claim(s2.id, owner, 0, randomUUID(), 'help', 'v1');
  await assert.rejects(store.claim(s3.id, owner, 0, randomUUID(), 'help', 'v1'), { code: 'capacity' });
  await store.cancel(session.id, owner, a.job.requestId); assert.equal((await store.poll(session.id, a.job)).cancel, true);
  await assert.rejects(store.finish(session.id, a.session, a.job, record(a.job), initialState()), { code: 'cancelled' });
  await store.finish(session.id, a.session, a.job, record(a.job, 'failed'), null);
  assert.equal((await store.get(session.id, owner)).session.revision, 1);
  await store.finish(s2.id, b.session, b.job, record(b.job), initialState());
});

test('budget is reserved atomically and refunds only unused execution time', async () => {
  const { store, owner, session } = await fixture({ commandMs: 1000, dailyMs: 1000 });
  const s2 = await store.create(owner, 'v1');
  const a = await store.claim(session.id, owner, 0, randomUUID(), 'help', 'v1');
  await assert.rejects(store.claim(s2.id, owner, 0, randomUUID(), 'help', 'v1'), { code: 'daily_budget' });
  await store.finish(session.id, a.session, a.job, { ...record(a.job), durationMs: 1000 }, initialState());
  await assert.rejects(store.claim(s2.id, owner, 0, randomUUID(), 'help', 'v1'), { code: 'daily_budget' });
});

test('stale leases recover without replay, late workers cannot overwrite state', async () => {
  const { store, owner, session } = await fixture();
  const a = await store.claim(session.id, owner, 0, randomUUID(), 'help', 'v1');
  await expireLease(store, session.id);
  const recovered = await store.get(session.id, owner);
  assert.equal(recovered.session.history[0].code, 'interrupted');
  const duplicate = await store.claim(session.id, owner, 0, a.job.requestId, 'help', 'v1');
  assert.equal(duplicate.status, 'recorded');
  const next = await store.claim(session.id, owner, 1, randomUUID(), 'help', 'v1');
  await assert.rejects(store.finish(session.id, a.session, a.job, record(a.job), initialState()), { code: 'lease_lost' });
  await store.finish(session.id, next.session, next.job, record(next.job), initialState());
});

test('version mismatch, session expiry, quota admission, rate limits, history trimming', async () => {
  const { store, owner, session } = await fixture({ storageBytes: 2304 * 1024, maxHistory: 2, transcriptBytes: 1000, commandRate: 2 });
  await assert.rejects(store.create(owner, 'v1'), { code: 'storage_full' });
  await assert.rejects(store.claim(session.id, owner, 0, randomUUID(), 'help', 'v2'), { code: 'incompatible_version' });
  await store.rate('ip', 'commands'); await store.rate('ip', 'commands');
  await assert.rejects(store.rate('ip', 'commands'), { code: 'rate_limit' });
  for (let rev = 0; rev < 3; rev++) {
    const a = await store.claim(session.id, owner, rev, randomUUID(), 'help', 'v1');
    await store.finish(session.id, a.session, a.job, record(a.job), initialState());
  }
  assert.equal((await store.get(session.id, owner)).session.history.length, 2);
  await store.remove(session.id, owner); await assert.rejects(store.get(session.id, owner), { code: 'not_found' });
  const exp = await fixture({ sessionTTL: 1 }); await new Promise(r => setTimeout(r, 1100));
  await assert.rejects(exp.store.get(exp.session.id, exp.owner), { code: 'not_found' });
});


test('oversized history keeps an outcome receipt and trimmed failures cannot replay with their old revision', async () => {
  const { store, owner, session } = await fixture({ transcriptBytes: 800, maxHistory: 1 });
  const first = await store.claim(session.id, owner, 0, randomUUID(), 'raw LXX Genesis 0 -1', 'v1');
  const large = { ...record(first.job), events: [{type:'output',kind:'text',text:'x'.repeat(5000)}] };
  await store.finish(session.id, first.session, first.job, large, null);
  const restored = await store.get(session.id, owner);
  assert.equal(restored.session.history[0].historyTruncated, true);
  assert.equal((await store.claim(session.id, owner, 0, first.job.requestId, first.job.command, 'v1')).status, 'recorded');
  const next = await store.claim(session.id, owner, 1, randomUUID(), 'help', 'v1');
  await store.finish(session.id, next.session, next.job, record(next.job, 'failed'), null);
  await assert.rejects(store.claim(session.id, owner, 0, first.job.requestId, first.job.command, 'v1'), {code:'stale_revision'});
});

test('usage aggregates reservations, refunds and conservative expired-lease charges', async () => {
  const { store, owner, session } = await fixture({ commandMs: 1000, dailyMs: 3000 });
  const a = await store.claim(session.id, owner, 0, randomUUID(), 'private command', 'v1');
  let usage = await store.usage();
  assert.equal(usage.occupiedSlots, 1); assert.equal(usage.reservedMs, 1000);
  assert.equal(usage.consumedMs, 0); assert.equal(usage.remainingMs, 2000);
  await store.finish(session.id, a.session, a.job, record(a.job), initialState());
  usage = await store.usage();
  assert.equal(usage.occupiedSlots, 0); assert.equal(usage.reservedMs, 0);
  assert.equal(usage.consumedMs, 20); assert.equal(usage.remainingMs, 2980);
  const b = await store.claim(session.id, owner, 1, randomUUID(), 'help', 'v1');
  usage = await store.usage(b.job.deadline + 30001);
  assert.equal(usage.occupiedSlots, 0); assert.equal(usage.reservedMs, 0);
  assert.equal(usage.consumedMs, 1020); assert.equal(usage.remainingMs, 1980);
  assert.doesNotMatch(JSON.stringify(usage), new RegExp(`${session.id}|${owner}|${a.job.token}|private command`));
});

test('usage midnight rollover keeps refunds on the admission day', async t => {
  const { store, owner } = await fixture({ commandMs: 1000, dailyMs: 3000 });
  const before = Date.parse('2030-02-02T23:59:59.900Z'), after = before + 200;
  t.mock.method(Date, 'now', () => before);
  const session = await store.create(owner, 'v1');
  const a = await store.claim(session.id, owner, 0, randomUUID(), 'help', 'v1');
  assert.equal((await store.usage()).reservedMs, 1000);
  Date.now.mock.mockImplementation(() => after);
  const nextDay = await store.usage();
  assert.equal(nextDay.occupiedSlots, 1); assert.equal(nextDay.reservedMs, 0);
  assert.equal(nextDay.remainingMs, 3000);
  assert.equal(nextDay.resetAt, Date.parse('2030-02-04T00:00:00Z'));
  await store.finish(session.id, a.session, a.job, record(a.job), initialState());
  assert.equal((await store.usage()).remainingMs, 3000);
  assert.equal((await store.usage(before)).consumedMs, 20);
});

test('anonymous browser activity is deduplicated, throttled, bounded and expires', async () => {
  const { store } = await fixture();
  const now = Date.now(), id = randomUUID();
  await store.activity(id, now); await store.activity(id, now + 1000);
  assert.equal((await store.usage(now + 1000)).activeBrowsers, 1);
  assert.equal((await store.usage(now + 900000)).activeBrowsers, 0, 'suppressed duplicate must not extend expiry');
  await store.activity(id, now); await store.activity(randomUUID(), now);
  assert.equal((await store.usage(now + 1)).activeBrowsers, 2);
  await admin('insert into bibref.activity select $1, i::text, $2 from generate_series(1, 10000) i', [store.global, now]);
  await store.activity(randomUUID(), now + 1);
  assert.equal((await store.usage(now + 1)).activeBrowsers, 10000);
});

const rateBucket = (store, owner) => `${store.prefix}:rate:sessions:owner:${owner}`;
const rateWindow = async (store, owner) => (await admin('select * from bibref.rate_window where bucket = $1', [rateBucket(store, owner)]))[0];
const expireRate = (store, owner, ms) => admin('update bibref.rate_window set expires_at = $2 where bucket = $1', [rateBucket(store, owner), Date.now() + ms]);

test('session limits isolate signed owners and atomically retain a broader network cap', async () => {
  const { store } = await fixture({ sessionRate: 2, sessionIpRate: 3 });
  await store.rate('owner-a', 'sessions', 'shared-ip');
  await store.rate('owner-a', 'sessions', 'shared-ip');
  await assert.rejects(store.rate('owner-a', 'sessions', 'shared-ip'), error => {
    assert.equal(error.code, 'rate_limit'); assert.equal(error.rateLimit, 'sessions');
    assert.ok(error.retryAfter > 3500 && error.retryAfter <= 3600); return true;
  });
  await store.rate('owner-b', 'sessions', 'shared-ip');
  await assert.rejects(store.rate('owner-c', 'sessions', 'shared-ip'), { code: 'rate_limit', rateLimit: 'sessionIps' });
  assert.equal((await rateWindow(store, 'owner-c')).used, 0, 'network rejection does not spend browser allowance');
  const other = await fixture({ sessionRate: 100, sessionIpRate: 3 });
  const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => other.store.rate(`owner-${i}`, 'sessions', 'one-ip')));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 3, 'concurrent cookie rotation cannot exceed the network cap');
});

test('rate-limit retry follows the remaining window and expires without extension', async () => {
  const { store } = await fixture({ sessionRate: 1 });
  await store.rate('owner', 'sessions', 'ip');
  await expireRate(store, 'owner', 1500);
  await assert.rejects(store.rate('owner', 'sessions', 'ip'), { code: 'rate_limit', retryAfter: 2 });
  await expireRate(store, 'owner', 40);
  await new Promise(resolve => setTimeout(resolve, 70));
  await store.rate('owner', 'sessions', 'ip');
  assert.ok((await rateWindow(store, 'owner')).expires_at - Date.now() > 3500000);
});

test('saved text returns exactly, in every script and with special characters', async () => {
  const { store, owner, session } = await fixture();
  const text = 'ἐν ἀρχῇ ἦν ὁ λόγος · Árvíztűrő tükörfúrógép · בְּרֵאשִׁית · "\'\\ $1 %s {}[] \u0000\u0001\u001f\u2028\ufeff \ud83d\ude00 \ud800 é e\u0301\r\n\t';
  const state = { ...initialState(), text: [text, text.repeat(50)], textset: [true, true] };
  const claim = await store.claim(session.id, owner, 0, randomUUID(), `find ${text.replaceAll('\u0000', '')}`, 'v1');
  const saved = { ...record(claim.job), numbers: [1e21, 0.1, 12345678901234567890, 1e-7], b: 1, a: { z: null, y: [] }, events: [{ type: 'output', kind: 'text', text }] };
  await store.finish(session.id, claim.session, claim.job, saved, state);
  const restored = (await store.get(session.id, owner)).session;
  assert.equal(JSON.stringify(restored.state), JSON.stringify(state));
  assert.equal(JSON.stringify(restored.history[0]), JSON.stringify(saved));
  assert.equal((await store.claim(session.id, owner, 0, claim.job.requestId, claim.job.command, 'v1')).status, 'recorded');
  const next = await store.claim(session.id, owner, 1, randomUUID(), text.replaceAll('\u0000', ''), 'v1');
  assert.equal((await store.get(session.id, owner)).active.command, next.job.command);
  await expireLease(store, session.id);
  assert.equal((await store.get(session.id, owner)).session.history[1].command, next.job.command, 'also when interrupted');
});

test('preview and production keep sessions apart and share slots, daily time, capacity and network limits', async () => {
  const shared = { global: `test:${randomUUID()}`, concurrency: 1, commandMs: 1000, dailyMs: 1500, storageBytes: 2 * 2304 * 1024, commandRate: 1 };
  const a = await fixture(shared), b = await fixture(shared);
  await assert.rejects(b.store.get(a.session.id, a.owner), { code: 'not_found' });
  const claim = await a.store.claim(a.session.id, a.owner, 0, randomUUID(), 'help', 'v1');
  await assert.rejects(b.store.claim(b.session.id, b.owner, 0, randomUUID(), 'help', 'v1'), { code: 'capacity' });
  await a.store.finish(a.session.id, claim.session, claim.job, { ...record(claim.job), durationMs: 1000 }, initialState());
  await assert.rejects(b.store.claim(b.session.id, b.owner, 0, randomUUID(), 'help', 'v1'), { code: 'daily_budget' });
  await assert.rejects(b.store.create(b.owner, 'v1'), { code: 'storage_full' });
  await a.store.rate('network', 'commands');
  await assert.rejects(b.store.rate('network', 'commands'), { code: 'rate_limit' });
});

test('expired rows that are still present are neither readable nor counted', async () => {
  const { store, owner, session } = await fixture({ concurrency: 1, storageBytes: 2 * 2304 * 1024 });
  const other = await store.create(owner, 'v1');
  const a = await store.claim(session.id, owner, 0, randomUUID(), 'help', 'v1');
  await expireLease(store, session.id);
  assert.equal((await store.usage()).occupiedSlots, 0);
  await store.claim(other.id, owner, 0, randomUUID(), 'help', 'v1');
  await assert.rejects(store.create(owner, 'v1'), { code: 'storage_full' });
  await change(store, session.id, 'expires_at = 1');
  await assert.rejects(store.get(session.id, owner), { code: 'not_found' });
  await assert.rejects(store.claim(session.id, owner, 0, randomUUID(), 'help', 'v1'), { code: 'not_found' });
  await assert.rejects(store.cancel(session.id, owner, a.job.requestId), { code: 'not_found' });
  await assert.rejects(store.remove(session.id, owner), { code: 'not_found' });
  assert.equal((await store.poll(session.id, a.job)).cancel, true);
  assert.ok((await store.create(owner, 'v1')).id, 'an expired session frees its capacity');
});

test('a refused request does not extend a rate window', async () => {
  const { store } = await fixture({ sessionRate: 1 });
  await store.rate('owner', 'sessions', 'ip');
  const before = await rateWindow(store, 'owner');
  for (let i = 0; i < 3; i++) await assert.rejects(store.rate('owner', 'sessions', 'ip'), { code: 'rate_limit' });
  assert.deepEqual(await rateWindow(store, 'owner'), before);
});

test('cleanup records interruptions, removes only expired rows and skips rows in use', async () => {
  const { store, owner, session } = await fixture();
  const cleanup = async () => (await admin('select bibref.cleanup() as result'))[0].result;
  const gone = await store.create(owner, 'v1'), busy = await store.create(owner, 'v1');
  const kept = await store.claim(session.id, owner, 0, randomUUID(), 'help', 'v1');
  await expireLease(store, session.id);
  await store.rate('old', 'sessions', 'ip'); await expireRate(store, 'old', -1);
  await store.rate('new', 'sessions', 'ip');
  await admin('insert into bibref.activity values ($1, $2, $3), ($1, $4, $5)', [store.global, 'old', Date.now() - 900001, 'new', Date.now()]);
  await admin(`insert into bibref.usage_day values ($1, current_date - 5, 1)`, [store.global]);
  await admin(`insert into bibref.rate_window select $1 || i, 1, 1 from generate_series(1, 30000) i`, [`${store.global}:flood:`]);
  await change(store, gone.id, 'expires_at = 1'); await change(store, busy.id, 'expires_at = 1');
  await holding('select 1 from bibref.session where id = $1 for update', [busy.id], cleanup);
  const count = async (table, where, value) => Number((await admin(`select count(*) from bibref.${table} where ${where} = $1`, [value]))[0].count);
  assert.equal(await count('session', 'id', gone.id), 0); assert.equal(await count('session', 'id', busy.id), 1, 'a row in use waits');
  assert.equal(Number((await admin('select count(*) from bibref.rate_window where starts_with(bucket, $1)', [`${store.global}:flood:`]))[0].count), 0, 'one run clears a flood');
  await cleanup();
  assert.equal(await count('session', 'id', busy.id), 0);
  assert.equal(await count('lease', 'session_id', session.id), 0);
  const restored = (await store.get(session.id, owner)).session;
  assert.equal(restored.history.length, 1); assert.equal(restored.history[0].code, 'interrupted');
  assert.equal(restored.history[0].requestId, kept.job.requestId);
  assert.equal(await rateWindow(store, 'old'), undefined); assert.equal((await rateWindow(store, 'new')).used, 1);
  assert.equal(await count('activity', 'scope', store.global), 1); assert.equal(await count('usage_day', 'scope', store.global), 1);
  assert.equal((await store.usage()).consumedMs, 10000, 'an interrupted command keeps its full charge');
});
