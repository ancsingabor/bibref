import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateCases, preflight } from './qa-live.mjs';
import { createProvider } from '../qa/provider.js';
import { draftView } from '../qa/passages.js';
import { article, fixtureProvider } from './fixtures/qa/article.js';
import { reviewedPrices, MODEL } from '../qa/config.js';

const now = Date.parse('2026-11-03T00:00:00.000Z');
const price = reviewedPrices({ formatVersion: 1, version: 'fixture', model: MODEL, encoding: 'o200k_base',
  reviewedAt: new Date(now).toISOString(), expiresAt: new Date(now + 60000).toISOString(),
  inputNanoUsdPerToken: 750, outputNanoUsdPerToken: 4500,
  wrapperTokens: { generation: 100, verification: 100 } }, now);
const bounds = { generation: { input: 2000, output: 1200 }, verification: { input: 5000, output: 300 } };
const cases = () => [
  ...Array.from({ length: 20 }, (_, pair) => ['hu', 'en'].map(language => ({
    id: `s${pair}-${language}`, pair: `s${pair}`, category: 'supported', language, question: 'fixture', bounds,
  }))).flat(),
  ...Array.from({ length: 10 }, (_, index) => ({ id: `o${index}`, category: 'objection', language: 'en', question: 'fixture', bounds })),
  ...Array.from({ length: 10 }, (_, index) => ({ id: `u${index}`, category: 'unsupported', language: 'hu', question: 'fixture', zeroCost: true })),
];

test('live preflight accounts for both counting and inference without touching a provider', () => {
  assert.deepEqual(preflight(cases(), price, { articles: [], topics: {} }), {
    operations: 60, calls: 200, inferenceCalls: 100, countingCalls: 100, reservedNanoUsd: '600000000',
  });
});

test('cheap extra paid cases cannot evade the separate 200-request ceiling', () => {
  const inventory = cases();
  inventory.push({ id: 'extra', category: 'unsupported', language: 'en', question: 'fixture',
    bounds: { generation: { input: 101, output: 1 }, verification: { input: 101, output: 1 } } });
  assert.throws(() => preflight(inventory, price, { articles: [], topics: {} }), { message: 'evaluation_call_budget' });
});

const measured = (question, language = 'en') => ({ question, language });

test('a size failure is an unanswered case, while other failures stop the run', async () => {
  const run = async outcomes => {
    const results = [];
    const left = [...outcomes];
    const evaluation = { corpus: { manifest: { version: 'v', rightsStatus: 'fixture' }, articles: [article],
      topics: { [article.id]: { en: ['sign'] } } }, bindingKey: Buffer.alloc(32), browserDigest: item => item.id,
    ledger: { admit: () => ({ fence: 'f', deadline: Date.now() + 60000 }), dispatch: (_operation, stage) => stage, confirm: () => true,
      uncertain: () => {}, finish: (_operation, payload) => payload } };
    const base = fixtureProvider();
    let error;
    await evaluateCases(outcomes.map((_, index) => ({ id: 'case' + index, ...measured('Can a sign refer beyond itself?') })), {
      evaluation, stop: Date.now() + 60000, results,
      providerFor: () => {
        const outcome = left.shift();
        return outcome === 'answered' ? base : { ...base, invoke() {
          if (outcome === 'unknown') throw new Error('timeout');
          return outcome;
        } };
      },
    }).catch(failure => { error = failure.message; });
    return { error, results: results.map(item => [item.id, item.result.status, item.reason]) };
  };
  const size = { cost: 0n, failed: true, reason: 'size_limit' };
  assert.deepEqual(await run([size, 'answered']), { error: undefined,
    results: [['case0', 'failed', 'size_limit'], ['case1', 'answered', null]] });
  const empty = { cost: 0n, value: { claims: [], translations: [], partial: false } };
  assert.deepEqual((await run([empty, 'answered'])).results[0], ['case0', 'abstained', 'empty_draft']);
  assert.deepEqual(await run([{ cost: 0n, failed: true }, 'answered']), { error: 'evaluation_stopped', results: [['case0', 'failed', null]] });
  assert.deepEqual(await run(['unknown', 'answered']), { error: 'evaluation_stopped', results: [['case0', 'uncertain', null]] });
});

test('the free check measures the drafting format that is sent', () => {
  const sections = article.sections.map(section => section.role === 'respondeo'
    ? { ...section, text: 'A sign can refer beyond its own material form to many other things. '.repeat(355).trim() } : section);
  const large = { ...article, sections };
  const input = articles => ({ ...measured('Can a sign refer beyond itself?'), articles });
  const provider = createProvider({ price });
  assert.equal(provider.fits('generation', input([large])), true, 'the raw article would fit');
  assert.equal(provider.fits('generation', input(draftView([large]))), false, 'the request that is sent does not');
  const inventory = cases();
  inventory.at(-1).question = 'Can a sign refer beyond itself?';
  inventory.at(-1).language = 'en';
  const check = articles => preflight(inventory, price, { articles, topics: { [article.id]: { en: ['sign'] } } });
  assert.throws(() => check([article]), { message: 'evaluation_zero_cost' });
  assert.equal(check([large]).operations, 60);
});
