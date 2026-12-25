import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MODEL } from '../qa/config.js';
import { articlePassages } from '../qa/passages.js';
import { corpusVersion } from '../qa/startup.js';
import { article, manifest } from './fixtures/qa/article.js';
import { corpusChecks, readiness } from './qa-readiness.mjs';

const seal = corpus => ({ ...corpus, manifest: { ...corpus.manifest, version: corpusVersion(corpus) } });
const corpus = seal({ manifest: { ...manifest, rightsStatus: 'approved' }, articles: [article], topics: { [article.id]: { hu: ['jel'], en: ['sign'] } } });
const ask = { hu: 'Mire utalhat egy jel?', en: 'Can a sign refer to a thing?' };
const cases = [
  ...Array.from({ length: 20 }, (_, pair) => ['hu', 'en'].map(language => (
    { id: `s${pair}-${language}`, pair: `s${pair}`, category: 'supported', language, question: ask[language] }))).flat(),
  ...Array.from({ length: 10 }, (_, index) => ({ id: `o${index}`, category: 'objection', language: 'en', question: ask.en })),
  ...Array.from({ length: 10 }, (_, index) => ({ id: `u${index}`, category: 'unsupported', language: 'en', question: 'Who won the latest election?' })),
];
const bindings = { cases: cases.filter(item => item.category !== 'unsupported').map(({ id }) => ({ id, articleId: article.id })) };
// The review is long expired; only a free check may accept it.
const prices = { formatVersion: 1, version: 'p', model: MODEL, encoding: 'o200k_base', reviewedAt: '2026-11-01T00:00:00.000Z',
  expiresAt: '2026-11-01T12:00:00.000Z', inputNanoUsdPerToken: 750, outputNanoUsdPerToken: 4500,
  wrapperTokens: { generation: 128, verification: 128 } };
const input = { corpus, cases, bindings, prices };
const failed = change => readiness({ ...input, ...change }).checks.filter(item => !item.pass).map(item => item.name);
const withArticle = change => seal({ ...corpus, articles: [{ ...article, ...change }] });
const withText = text => withArticle({ sections: article.sections.map(section => section.role === 'respondeo'
  ? { ...section, text, hash: createHash('sha256').update(text).digest('hex') } : section) });

test('good inputs pass every check without network access', t => {
  t.mock.method(Socket.prototype, 'connect', () => assert.fail('network access'));
  const { checks, bounded } = readiness(input);
  assert.deepEqual(checks.map(item => [item.name, item.pass]), ['Corpus', 'Passages complete', 'Passages exact', 'Passage IDs', 'Case set',
    'Retrieval', 'Drafting limit', 'Verification limit', 'Evaluation limits'].map(name => [name, true]));
  assert.deepEqual(bounded.map(({ bounds: _bounds, zeroCost: _zeroCost, ...item }) => item), cases);
  assert.equal(bounded.filter(item => item.zeroCost).length, 10);
  assert.ok(bounded.every(item => item.zeroCost || (item.bounds.generation.output === 1200 && item.bounds.verification.input === 5000)));
});

test('damaged sources and passages fail', () => {
  const names = (value, split) => corpusChecks(value, split).filter(item => !item.pass).map(item => item.name);
  assert.deepEqual(names(corpus), []);
  assert.deepEqual(names({ ...corpus, manifest: { ...corpus.manifest, rightsStatus: 'fixture' } }), ['Corpus']);
  const altered = structuredClone(corpus);
  altered.articles[0].sections[3].text += ' Altered.';
  assert.deepEqual(names(altered), ['Corpus', 'Passages exact']);
  const change = edit => source => edit(articlePassages(source));
  const main = article.sections[3];
  const cut = (start, end) => change(all => all.map(item => item.sectionId === main.id
    ? { ...item, start, end, text: [...main.text].slice(start, end).join('') } : item));
  assert.deepEqual(names(corpus, cut(0, 39)), ['Passages complete', 'Passages exact'], 'an ending inside a word');
  assert.deepEqual(names(corpus, cut(3, [...main.text].length)), ['Passages complete', 'Passages exact'], 'a start inside a word');
  assert.deepEqual(names(corpus, change(all => all.slice(1))), ['Passages exact'], 'a missing passage');
  assert.deepEqual(names(corpus, change(all => all.map(item => ({ ...item, id: 'q1a1-1' })))), ['Passage IDs']);
  const abbreviated = withText('A sign refers beyond its form, as Dionysius says in Div. Nom. The rest of this sentence follows here.');
  const split = change(all => all.flatMap(item => item.sectionId !== main.id ? [item] : [
    { ...item, end: 61, text: item.text.slice(0, 61) }, { ...item, id: 'q1a1-9', start: 62, text: item.text.slice(62) }]));
  assert.deepEqual(names(abbreviated), []);
  assert.deepEqual(names(abbreviated, split), ['Passages complete'], 'an abbreviation is not a sentence end');
});

test('a wrong case set, article, size or budget fails', () => {
  assert.deepEqual(failed({ cases: cases.slice(1) }), ['Case set', 'Evaluation limits']);
  assert.deepEqual(failed({ cases: [cases[1], ...cases.slice(1)] }), ['Case set', 'Evaluation limits']);
  assert.deepEqual(failed({ bindings: { cases: [{ id: cases[0].id, articleId: 'fixture.q9.a9' }, ...bindings.cases.slice(1)] } }), ['Retrieval']);
  assert.deepEqual(failed({ bindings: { cases: bindings.cases.slice(1) } }), ['Retrieval']);
  const sentence = 'A sign can refer beyond its own material form to many other things. ';
  assert.deepEqual(failed({ corpus: withText(sentence.repeat(600).trim()) }),
    ['Retrieval', 'Drafting limit', 'Verification limit', 'Evaluation limits'], 'nothing can be sent');
  assert.deepEqual(failed({ corpus: withText(sentence.repeat(265).trim()) }), ['Verification limit', 'Evaluation limits']);
  assert.deepEqual(failed({ prices: { ...prices, outputNanoUsdPerToken: 45000 } }), ['Evaluation limits']);
  assert.throws(() => readiness({ ...input, prices: { ...prices, model: 'other' } }), { message: 'readiness_prices' });
});

const run = (...args) => new Promise(resolve => execFile(process.execPath,
  [join(import.meta.dirname, 'qa-readiness.mjs'), ...args], (error, stdout, stderr) => resolve({ code: error?.code ?? 0, output: stdout + stderr })));

test('the command prints totals only and guards its files', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'qa-readiness-'));
  t.after(() => rm(folder, { recursive: true }));
  const path = name => join(folder, name + '-path-sentinel.json');
  for (const [name, value] of Object.entries(input)) await writeFile(path(name), JSON.stringify(value));
  const args = Object.keys(input).flatMap(name => ['--' + name, path(name)]);
  const good = await run(...args, '--write-bounds', path('out'));
  assert.equal(good.code, 0, good.output);
  assert.equal(good.output.trim().split('\n').length, 9);
  assert.doesNotMatch(good.output, /sentinel|fixture|sign|election|s0-|q1a1|fail/);
  const written = await readFile(path('out'), 'utf8');
  assert.equal(JSON.parse(written).length, 60);

  const again = await run(...args, '--write-bounds', path('out'));
  assert.equal(again.code, 1, 'an existing file is never overwritten');
  assert.equal(await readFile(path('out'), 'utf8'), written);

  await writeFile(path('cases'), JSON.stringify(cases.slice(1)));
  const bad = await run(...args, '--write-bounds', path('new'));
  assert.equal(bad.code, 1);
  assert.match(bad.output, /^fail {2}Case set/m);
  await assert.rejects(readFile(path('new')), { code: 'ENOENT' }, 'limits are written only when all checks pass');

  await writeFile(path('cases'), JSON.stringify(cases));
  const inside = join(import.meta.dirname, 'new-limits.json');
  for (const wrong of [['--corpus', 'corpus.json', ...args.slice(2)], [...args, '--write-bounds', inside]]) {
    const denied = await run(...wrong);
    assert.equal(denied.code, 1, 'relative inputs and output inside the repository are refused');
    assert.doesNotMatch(denied.output, /pass|limits|corpus\.json/);
  }
  await assert.rejects(readFile(inside), { code: 'ENOENT' });
});
