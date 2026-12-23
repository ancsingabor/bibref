import assert from 'node:assert/strict';
import { test } from 'node:test';
import { preflight } from './qa-live.mjs';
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
