import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createService } from '../qa/service.js';
import { article } from './fixtures/qa/article.js';

test('unknown transport outcome preserves the fence and duplicate never dispatches', async () => {
  let admitted = false;
  let sent = 0;
  let uncertain = 0;
  const answer = createService({
    corpus: { articles: [article], topics: { [article.id]: { en: ['sign'] } }, manifest: { version: 'fixture', rightsStatus: 'fixture' } },
    admission: {
      admit() {
        if (admitted) return { status: 'uncertain' };
        admitted = true;
        return { fence: 'fixture', deadline: Date.now() + 60000 };
      },
      dispatch: () => 'fixture-token',
      uncertain() { uncertain++; },
      finish() { assert.fail('uncertain work cannot finish'); },
    },
    provider: {
      stages: { generation: {}, verification: {} },
      fits: () => true,
      invoke() { sent++; throw new Error('timeout'); },
    },
  });
  const request = { id: 'fixture', language: 'en', question: 'Can a sign refer beyond itself?' };
  assert.equal((await answer(request)).status, 'uncertain');
  assert.equal((await answer(request)).status, 'uncertain');
  assert.equal(sent, 1);
  assert.equal(uncertain, 1);
});

test('known generation refusal settles as a failure and skips verification', async () => {
  const stages = [];
  const answer = createService({
    corpus: { articles: [article], topics: { [article.id]: { en: ['sign'] } },
      manifest: { version: 'fixture', rightsStatus: 'fixture' } },
    admission: {
      admit: () => ({ fence: 'fixture', deadline: Date.now() + 60000 }),
      dispatch: (_operation, stage) => { stages.push(stage); return stage; },
      confirm: (_operation, _stage, _token, cost) => { assert.equal(cost, 7n); return true; },
      finish: (_operation, payload) => payload,
    },
    provider: { stages: {}, fits: () => true, invoke: () => ({ cost: 7n, failed: true }) },
  });
  const result = await answer({ id: 'fixture', language: 'en', question: 'Can a sign refer beyond itself?' });
  assert.equal(result.status, 'failed');
  assert.deepEqual(stages, ['generation']);
});

test('late completion after disconnect cannot publish or trigger another dispatch', async () => {
  let complete;
  let started;
  const sent = new Promise(resolve => { started = resolve; });
  const late = new Promise(resolve => { complete = resolve; });
  let dispatches = 0;
  let admitted = false;
  const answer = createService({
    corpus: { articles: [article], topics: { [article.id]: { en: ['sign'] } },
      manifest: { version: 'fixture', rightsStatus: 'fixture' } },
    admission: {
      admit() {
        if (admitted) return { status: 'running' };
        admitted = true;
        return { fence: 'fixture', deadline: Date.now() + 10000 };
      },
      dispatch() { dispatches++; return 'token'; },
      confirm: () => false,
      finish: () => assert.fail('late result was published'),
    },
    provider: { stages: {}, fits: () => true, invoke() { started(); return late; } },
  });
  const request = { id: 'fixture', language: 'en', question: 'Can a sign refer beyond itself?' };
  const disconnected = new AbortController();
  const client = Promise.race([answer(request), new Promise(resolve => {
    disconnected.signal.addEventListener('abort', () => resolve('disconnected'), { once: true });
  })]);
  await sent;
  disconnected.abort();
  assert.equal(await client, 'disconnected');
  assert.equal((await answer(request)).status, 'running');
  complete({ cost: 1n, value: {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(dispatches, 1);
});

import { fixtureProvider } from './fixtures/qa/article.js';

function accountedService(overrides = {}) {
  const log = { dispatched: [], confirmed: [], uncertain: [], finished: [] };
  const base = fixtureProvider();
  const answer = createService({
    corpus: { articles: [article], topics: { [article.id]: { en: ['sign'] } },
      manifest: { version: 'fixture', rightsStatus: 'fixture' } },
    admission: {
      admit: () => ({ fence: 'fixture', deadline: Date.now() + 60000 }),
      dispatch: (_operation, stage) => { log.dispatched.push(stage); return stage; },
      confirm: (_operation, stage, _token, cost) => { log.confirmed.push([stage, cost]); return true; },
      uncertain: (_operation, stage) => { log.uncertain.push(stage); },
      finish: (_operation, payload) => { log.finished.push(payload.status); return payload; },
    },
    provider: {
      stages: {}, fits: overrides.fits ?? (() => true),
      invoke(stage, input) {
        return overrides[stage] ? overrides[stage](input) : { ...base.invoke(stage, input), cost: 3n };
      },
    },
  });
  return { log, ask: () => answer({ id: 'fixture', language: 'en', question: 'Can a sign refer beyond itself?' }) };
}

for (const [name, overrides, status, confirmed] of [
  ['both stages settle for a verified answer', {}, 'answered', [['generation', 3n], ['verification', 3n]]],
  ['verification refusal settles both known costs as a failure',
    { verification: () => ({ cost: 2n, failed: true }) }, 'failed', [['generation', 3n], ['verification', 2n]]],
  ['a rejected generation count settles at zero and stops',
    { generation: () => ({ cost: 0n, failed: true }) }, 'failed', [['generation', 0n]]],
  ['a rejected verification count keeps only the generation cost',
    { verification: () => ({ cost: 0n, failed: true }) }, 'failed', [['generation', 3n], ['verification', 0n]]],
  ['an unsupported verdict withholds the answer',
    { verification: ({ candidate }) => ({ cost: 2n, value: { language: 'en', translations: [],
      claims: candidate.answer.claims.map(({ id }) => ({ id, verdict: 'unsupported', roleCorrect: true })) } }) },
    'abstained', [['generation', 3n], ['verification', 2n]]],
  ['a verifier that omits a claim withholds the answer',
    { verification: () => ({ cost: 2n, value: { language: 'en', claims: [], translations: [] } }) },
    'abstained', [['generation', 3n], ['verification', 2n]]],
  ['context too large to verify abstains without a second call',
    { fits: stage => stage === 'generation' }, 'abstained', [['generation', 3n]]],
  ['an invalid citation abstains without a second call',
    { generation: () => ({ cost: 3n, value: { partial: false, translations: [],
      claims: [{ id: 'c1', kind: 'attribution', text: 'Invented.', citations: ['e1'] }],
      citations: [{ id: 'e1', articleId: 'fixture.missing', editionId: article.editionId,
        sectionId: 'answer', hash: 'x', spans: [{ start: 0, end: 1 }] }] } }) },
    'abstained', [['generation', 3n]]],
]) {
  test(name, async () => {
    const { log, ask } = accountedService(overrides);
    const result = await ask();
    assert.equal(result.status, status);
    assert.deepEqual(log.confirmed, confirmed);
    assert.deepEqual(log.dispatched, confirmed.map(([stage]) => stage));
    assert.deepEqual(log.uncertain, []);
    assert.deepEqual(log.finished, [status]);
    if (status !== 'answered') assert.ok(!result.answer?.claims.length, 'unverified claims were published');
  });
}

test('an unknown verification result stays uncertain and publishes no draft', async () => {
  const { log, ask } = accountedService({ verification: () => { throw new Error('timeout'); } });
  const result = await ask();
  assert.deepEqual(result, { requestId: 'fixture', status: 'uncertain', retryAfter: 2 });
  assert.deepEqual(log.confirmed, [['generation', 3n]]);
  assert.deepEqual(log.uncertain, ['verification']);
  assert.deepEqual(log.finished, []);
});

test('a lost dispatch acknowledgment never reaches the provider', async () => {
  const answer = createService({
    corpus: { articles: [article], topics: { [article.id]: { en: ['sign'] } },
      manifest: { version: 'fixture', rightsStatus: 'fixture' } },
    admission: {
      admit: () => ({ fence: 'fixture', deadline: Date.now() + 60000 }),
      dispatch: () => { throw new Error('accounting_unavailable'); },
      finish: () => assert.fail('finished without a dispatch outcome'),
    },
    provider: { stages: {}, fits: () => true, invoke: () => assert.fail('sent without a dispatch fence') },
  });
  await assert.rejects(answer({ id: 'fixture', language: 'en', question: 'Can a sign refer beyond itself?' }),
    { message: 'accounting_unavailable' });
});
