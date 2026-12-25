// Runs all 60 cases through the real runner, service and cost tracking with a fake
// model. No provider key, provider request or cost. Usage: rehearsal.mjs <new folder>
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { MODEL } from '../../qa/config.js';
import { runEvaluation } from '../qa-live.mjs';

process.env.QA_EVALUATION_REHEARSAL = '1';
assert.ok(!process.env.BIBREF_QA_PROVIDER_KEY, 'a rehearsal must not have a provider key');
const { reports } = await import('./adapter.mjs');
const path = name => fileURLToPath(new URL(name, import.meta.url));
const evidence = resolve(process.argv[2]);
await mkdir(evidence, { mode: 0o700 });

const made = { hu: 'Próbaválasz, nem Aquinói Tamás állítása. ', en: 'Rehearsal answer, not a statement by Aquinas. ' };
const claim = (language, passages) => ({ text: made[language].repeat(2).trim(), kind: 'attribution', passages });
// A large but allowed draft: six claims with two neighboring passages each.
const complete = ({ language, articles }) => {
  const ids = articles.flatMap(article => article.sections.filter(section => section.role === 'respondeo')
    .flatMap(section => section.passages.map(([id]) => id)));
  return Array.from({ length: 6 }, (_, index) => claim(language, [...new Set([0, 1].map(next => ids[(2 * index + next) % ids.length]))]));
};
const none = { 'abstained no_matching_source': 10 };
const spent = 1000 * 750 + 100 * 4500;
const scenarios = {
  answered: { results: { ...none, answered: 50 }, settled: 100 * spent, requests: { count: 100, inference: 100 } },
  invalid: { claims: ({ language }) => [claim(language, ['q0a0-1'])],
    results: { ...none, 'abstained invalid_citation': 50 }, settled: 50 * spent, requests: { count: 50, inference: 50 } },
  unconfirmed: { verdict: 'unknown', results: { ...none, 'abstained failed_verification': 50 }, settled: 100 * spent, requests: { count: 100, inference: 100 } },
  oversized: { counted: 7001, results: { ...none, 'failed size_limit': 50 }, settled: 0, requests: { count: 50, inference: 0 } },
  // A lost reply may have cost money: the run stops and its maximum stays reserved.
  lost: { lost: true, stops: true, requests: { count: 1, inference: 1 } },
};

for (const [name, { claims = complete, verdict = 'supported', counted = 1000, lost, stops, ...expected }] of Object.entries(scenarios)) {
  const requests = { count: 0, inference: 0 };
  const provider = {
    async countTransport() {
      requests.count++;
      return { status: 200, body: JSON.stringify({ object: 'response.input_tokens', input_tokens: counted }) };
    },
    async transport(body) {
      requests.inference++;
      if (lost) throw new Error('lost');
      const request = JSON.parse(body);
      const input = JSON.parse(request.input[0].content);
      const value = request.text.format.name === 'generation' ? { claims: claims(input), translations: [], partial: false }
        : { language: input.language, claims: input.claims.map(({ id }) => ({ id, verdict, roleCorrect: true })), translations: [] };
      return { status: 200, body: JSON.stringify({ model: MODEL, status: 'completed', usage: { input_tokens: 1000, output_tokens: 100 },
        output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(value) }] }] }) };
    },
  };
  const run = runEvaluation({ cases: path('cases.json'), adapter: path('adapter.mjs'), evidence: join(evidence, name) }, provider);
  if (stops) await assert.rejects(run, { message: 'evaluation_stopped' });
  else await run;
  const report = reports.at(-1);
  assert.deepEqual(requests, expected.requests, name);
  assert.equal(report.halted, null, name);
  if (stops) {
    assert.ok(report.reservedNanoUsd > 0, name);
  } else {
    assert.deepEqual(report.results, expected.results, name);
    assert.deepEqual([report.settledNanoUsd, report.reservedNanoUsd], [expected.settled, 0], name);
  }
  console.log('pass  ' + name);
}
