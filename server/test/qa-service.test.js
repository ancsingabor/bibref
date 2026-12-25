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
  const log = { dispatched: [], confirmed: [], uncertain: [], finished: [], reasons: [], inputs: [] };
  const base = fixtureProvider();
  const answer = createService({
    corpus: { articles: [article], topics: { [article.id]: { en: ['sign'] } },
      manifest: { version: 'fixture', rightsStatus: 'fixture' } },
    admission: {
      admit: () => ({ fence: 'fixture', deadline: Date.now() + 60000 }),
      dispatch: (_operation, stage) => { log.dispatched.push(stage); return stage; },
      confirm: (_operation, stage, _token, cost) => { log.confirmed.push([stage, cost]); return true; },
      uncertain: (_operation, stage) => { log.uncertain.push(stage); },
      finish: (_operation, payload, reason) => { log.finished.push(payload.status); log.reasons.push(reason); return payload; },
    },
    provider: {
      stages: {}, fits: overrides.fits ?? (() => true),
      invoke(stage, input) {
        log.inputs.push([stage, input]);
        return overrides[stage] ? overrides[stage](input) : { ...base.invoke(stage, input), cost: 3n };
      },
    },
  });
  return { log, ask: (question = 'Can a sign refer beyond itself?', language = 'en') => answer({ id: 'fixture', language, question }) };
}

const usable = { text: 'A sign may refer beyond itself.', kind: 'attribution', passages: ['q1a1-4'] };
const drafted = value => ({ generation: () => ({ cost: 3n, value: { claims: [usable], translations: [], partial: false, ...value } }) });
const both = [['generation', 3n], ['verification', 2n]];
for (const [name, overrides, status, confirmed, reason] of [
  ['both stages settle for a verified answer', {}, 'answered', [['generation', 3n], ['verification', 3n]]],
  ['a drafting refusal is a failure without a reason', { generation: () => ({ cost: 1n, failed: true }) }, 'failed', [['generation', 1n]]],
  ['verification refusal settles both known costs as a failure',
    { verification: () => ({ cost: 2n, failed: true }) }, 'failed', both],
  ['a rejected generation count settles at zero and stops',
    { generation: () => ({ cost: 0n, failed: true }) }, 'failed', [['generation', 0n]]],
  ['a rejected verification count keeps only the generation cost',
    { verification: () => ({ cost: 0n, failed: true }) }, 'failed', [['generation', 3n], ['verification', 0n]]],
  ['a draft over the size limit keeps the failure message',
    { generation: () => ({ cost: 3n, failed: true, reason: 'size_limit' }) }, 'failed', [['generation', 3n]], 'size_limit'],
  ['a verdict over the size limit keeps the failure message',
    { verification: () => ({ cost: 2n, failed: true, reason: 'size_limit' }) }, 'failed', both, 'size_limit'],
  ['an unsupported verdict withholds the answer',
    { verification: ({ claims }) => ({ cost: 2n, value: { language: 'en', translations: [],
      claims: claims.map(({ id }) => ({ id, verdict: 'unsupported', roleCorrect: true })) } }) },
    'abstained', both, 'failed_verification'],
  ['a verifier that omits a claim withholds the answer',
    { verification: () => ({ cost: 2n, value: { language: 'en', claims: [], translations: [] } }) },
    'abstained', both, 'failed_verification'],
  ['one failed claim withholds the approved ones too',
    { ...drafted({ claims: [usable, usable] }), verification: ({ claims }) => ({ cost: 2n, value: { language: 'en', translations: [],
      claims: claims.map(({ id }, index) => ({ id, verdict: index ? 'unsupported' : 'supported', roleCorrect: true })) } }) },
    'abstained', both, 'failed_verification'],
  ['a failed translation withholds the answer',
    { ...drafted({ translations: [{ passage: 'q1a1-4', text: 'Fordítás.' }] }), verification: () => ({ cost: 2n, value: { language: 'en',
      claims: [{ id: 'c1', verdict: 'supported', roleCorrect: true }], translations: [{ passage: 'q1a1-4', verdict: 'supported', faithful: false }] } }) },
    'abstained', both, 'failed_verification'],
  ['a wrong-language answer is withheld',
    { verification: ({ claims }) => ({ cost: 2n, value: { language: 'hu', translations: [],
      claims: claims.map(({ id }) => ({ id, verdict: 'supported', roleCorrect: true })) } }) },
    'abstained', both, 'failed_verification'],
  ['context too large to verify abstains without a second call',
    { fits: stage => stage === 'generation' }, 'abstained', [['generation', 3n]], 'size_limit'],
  ['a matching article too large to draft from abstains without a call',
    { fits: () => false }, 'abstained', [], 'size_limit'],
  ['an empty draft abstains without a second call', drafted({ claims: [] }), 'abstained', [['generation', 3n]], 'empty_draft'],
  ['an invalid citation abstains without a second call',
    drafted({ claims: [{ ...usable, passages: ['q9a9-1'] }] }), 'abstained', [['generation', 3n]], 'invalid_citation'],
]) {
  test(name, async () => {
    const { log, ask } = accountedService(overrides);
    const result = await ask();
    assert.equal(result.status, status);
    assert.deepEqual(log.confirmed, confirmed);
    assert.deepEqual(log.dispatched, confirmed.map(([stage]) => stage));
    assert.deepEqual(log.uncertain, []);
    assert.deepEqual(log.finished, [status]);
    assert.deepEqual(log.reasons, [reason]);
    if (reason) assert.ok(!JSON.stringify(result).includes(reason), 'the visitor received the reason');
    if (status !== 'answered') {
      assert.ok(!result.answer?.claims.length, 'unverified claims were published');
      assert.doesNotMatch(JSON.stringify(result), /refer beyond|Fordítás|q\da\d/);
    }
    if (status === 'abstained') assert.deepEqual(result.answer.limitations, ['The available sources do not support an answer.']);
    if (status === 'failed') assert.equal(result.message, 'The answer could not be verified.');
  });
}

test('an unmatched question is declined in its language without a call', async () => {
  const { log, ask } = accountedService();
  const result = await ask('Ki nyerte a legutóbbi választást?', 'hu');
  assert.deepEqual([result.status, result.citations, result.answer.limitations],
    ['abstained', [], ['A rendelkezésre álló források nem támasztanak alá választ.']]);
  assert.deepEqual([log.dispatched, log.reasons], [[], ['no_matching_source']]);
});

test('the verifier sees each claim with its own passages, whole articles and no repeated quotation', async () => {
  const { log, ask } = accountedService(drafted({ claims: [usable, { ...usable, passages: ['q1a1-1', 'q1a1-5'] }] }));
  const result = await ask();
  assert.equal(result.status, 'answered');
  assert.deepEqual(Object.keys(result).sort(), ['answer', 'citations', 'corpusVersion', 'language', 'requestId', 'status', 'translations']);
  const [stage, input] = log.inputs[1];
  assert.equal(stage, 'verification');
  assert.deepEqual(input.claims.map(item => item.passages), [['q1a1-4'], ['q1a1-1', 'q1a1-5']]);
  const [sent] = input.articles;
  assert.equal(sent.sections.length, article.sections.length);
  const texts = sent.sections.flatMap(item => item.text);
  assert.deepEqual(texts.filter(Array.isArray).map(([id]) => id), ['q1a1-1', 'q1a1-4', 'q1a1-5']);
  for (const section of article.sections) {
    assert.equal(JSON.stringify(input).split(JSON.stringify(section.text).slice(1, -1)).length, 2, 'each text is sent once');
  }
});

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

test('Q&A stays disabled when the server and database schema versions differ', async () => {
  const { activation, MODEL } = await import('../qa/config.js');
  const now = Date.parse('2026-11-03T00:00:00.000Z');
  const key = fill => '1:' + Buffer.alloc(32, fill).toString('base64url');
  const env = { BIBREF_QA_ENABLED: '1', BIBREF_QA_ORIGIN: 'https://qa.example.test', BIBREF_QA_EPOCH: 'e',
    BIBREF_QA_COOKIE_SECRET: key(1), BIBREF_QA_BINDING_SECRET: key(2), BIBREF_QA_RECEIPT_KEY: key(3),
    BIBREF_QA_DATABASE_URL: 'postgres://fixture.invalid/fixture', BIBREF_QA_PROVIDER_KEY: 'fixture' };
  const corpus = { rightsStatus: 'approved', version: 'a'.repeat(64), rightsEvidenceRef: 'fixture', approvedAt: '2026-11-01T00:00:00.000Z' };
  const prices = { formatVersion: 1, version: 'p', model: MODEL, encoding: 'o200k_base', reviewedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 60000).toISOString(), inputNanoUsdPerToken: 750, outputNanoUsdPerToken: 4500,
    wrapperTokens: { generation: 100, verification: 100 } };
  const control = { enabled: true, epoch: 'e', canonicalOrigin: env.BIBREF_QA_ORIGIN, corpusVersion: corpus.version, priceVersion: 'p' };
  const enabled = schemaVersion => activation({ env, corpus, prices, now, control: { ...control, schemaVersion } }).enabled;
  assert.deepEqual([1, 2, 3].map(enabled), [false, true, false]);
});
