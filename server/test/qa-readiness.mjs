// Free check of the corpus and frozen evaluation cases. It prints totals
// only and never contacts a provider. See specs/005-reliable-qa-citations.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { normalizeQuestion } from '../qa/api.js';
import { reviewedPrices } from '../qa/config.js';
import { articlePassages, draftView, offeredPassages, verificationView } from '../qa/passages.js';
import { createProvider } from '../qa/provider.js';
import { retrieve } from '../qa/retrieval.js';
import { corpusVersion } from '../qa/startup.js';
import { preflight, privatePath } from './qa-live.mjs';

// The largest draft of the November evaluation needed 541 tokens.
const DRAFT_ROOM = 750;

const digest = value => createHash('sha256').update(value).digest('hex');
const check = (name, pass, totals) => ({ name, pass, totals });

// Written separately from the splitting rule, so that a mistake there is noticed.
const word = /[\p{L}\p{N}]/u;
const unfinished = /(?:\b(?:i\.\s?e|e\.\s?g|viz|cf|vol|Obj|Div|Nom|Metaph|Phys|Ethic|Trin|Civ|Dei|Gen|Matt|Rom|Cor)|(?<![\p{L}])\p{L}|\s[ivxlc]+)\.$/u;
function complete(text, chars, { start, end }) {
  const before = chars.slice(0, start).join('');
  const after = chars.slice(end).join('');
  if ((before && word.test(before.at(-1)) && word.test(text[0])) || (after && word.test(text.at(-1)) && word.test(after[0]))) return false;
  if (before.trim() && (!/\s$/.test(before) || !/^[^\p{L}\p{N}]*\p{Lu}/u.test(text))) return false;
  if (!after.trim()) return true;
  return /^\s/.test(after) && /[.?!][^\p{L}\p{N}\s]*$/u.test(text) && !unfinished.test(text) &&
    text.split('(').length <= text.split(')').length && text.split('[').length <= text.split(']').length &&
    text.split('"').length % 2 === 1;
}

export function corpusChecks(corpus, split = articlePassages) {
  const ids = new Set();
  let passages = 0;
  let incomplete = 0;
  let sections = 0;
  let changed = 0;
  for (const article of corpus.articles) {
    const all = split(article);
    for (const passage of all) ids.add(passage.id);
    passages += all.length;
    for (const section of article.sections) {
      sections++;
      const chars = [...section.text];
      let position = 0;
      let exact = digest(section.text) === section.hash;
      for (const passage of all.filter(item => item.sectionId === section.id)) {
        exact &&= passage.start >= position && !chars.slice(position, passage.start).join('').trim() &&
          chars.slice(passage.start, passage.end).join('') === passage.text;
        position = passage.end;
        if (!passage.text || !complete(passage.text, chars, passage)) incomplete++;
      }
      if (!exact || chars.slice(position).join('').trim()) changed++;
    }
  }
  return [
    check('Corpus', corpus.manifest.rightsStatus === 'approved' && corpusVersion(corpus) === corpus.manifest.version,
      `${corpus.articles.length} articles`),
    check('Passages complete', passages > 0 && !incomplete, `${passages} passages, ${incomplete} incomplete`),
    check('Passages exact', sections > 0 && !changed, `${sections} sections, ${changed} changed`),
    check('Passage IDs', ids.size === passages, `${ids.size} unique`),
  ];
}

function caseSet(cases) {
  const count = (category, language) => cases.filter(item => item.category === category && (!language || item.language === language)).length;
  const pairs = new Set(cases.filter(item => item.category === 'supported').map(item => item.pair));
  return cases.length === 60 && new Set(cases.map(item => item.id)).size === 60 && pairs.size === 20 &&
    count('supported', 'hu') === 20 && count('supported', 'en') === 20 && count('objection') === 10 && count('unsupported') === 10;
}

export function readiness({ corpus, cases, bindings, prices }) {
  // Nothing is bought here, so the prices only have to be valid on their review date.
  const price = reviewedPrices(prices, Date.parse(prices.reviewedAt));
  if (!price) throw new Error('readiness_prices');
  const provider = createProvider({ price, transport: () => { throw new Error('readiness_dispatch'); } });
  const expected = new Map(bindings.cases.map(item => [item.id, item.articleId]));
  const bounded = [];
  let found = 0;
  let wanted = 0;
  let unfit = 0;
  let largest = 0;
  let room = Infinity;
  for (const { bounds: _bounds, zeroCost: _zeroCost, ...item } of cases) {
    const data = { question: normalizeQuestion(item.question), language: item.language };
    const draft = articles => ({ ...data, articles: draftView(articles) });
    const packs = retrieve(data.question, data.language, corpus, articles => provider.fits('generation', draft(articles)));
    if (item.category !== 'unsupported') {
      wanted++;
      if (packs.some(article => article.id === expected.get(item.id))) found++;
    }
    if (!packs.length) {
      if (retrieve(data.question, data.language, corpus, () => true).length) unfit++;
      bounded.push({ ...item, zeroCost: true });
      continue;
    }
    const input = provider.measure('generation', draft(packs));
    largest = Math.max(largest, input);
    // Twelve citations spread over the articles separate the text into the most parts.
    const ids = [...offeredPassages(packs).keys()];
    const step = Math.max(2, Math.floor(ids.length / 12));
    const cited = new Set(ids.filter((_, index) => index % step === 1).slice(0, 12));
    room = Math.min(room, provider.stages.verification.input -
      provider.measure('verification', { ...data, claims: [], translations: [], articles: verificationView(packs, cited) }));
    const { generation, verification } = provider.stages;
    bounded.push({ ...item, bounds: { generation: { input, output: generation.output },
      verification: { input: verification.input, output: verification.output } } });
  }
  let evaluation;
  try {
    evaluation = preflight(bounded, price, corpus);
  } catch {
    // The check below reports the failure without naming a case.
  }
  return { bounded, checks: [
    ...corpusChecks(corpus),
    check('Case set', caseSet(cases), `${cases.length} cases`),
    check('Retrieval', wanted > 0 && found === wanted, `${found} of ${wanted} expected articles found`),
    check('Drafting limit', !unfit && largest > 0, `${unfit} too large, largest ${largest} of ${provider.stages.generation.input} tokens`),
    check('Verification limit', room >= DRAFT_ROOM && room < Infinity, `at least ${room} tokens left for a draft, ${DRAFT_ROOM} needed`),
    check('Evaluation limits', Boolean(evaluation), evaluation
      ? `$${(Number(evaluation.reservedNanoUsd) / 1e9).toFixed(4)} reserved, ${evaluation.calls} requests` : 'over a limit or incomplete'),
  ] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const names = ['corpus', 'cases', 'bindings', 'prices'];
    const { values } = parseArgs({ options: Object.fromEntries([...names, 'write-bounds'].map(name => [name, { type: 'string' }])) });
    const output = values['write-bounds'];
    if (!names.every(name => values[name] && isAbsolute(values[name])) || (output !== undefined && !privatePath(output))) throw new Error('readiness_paths');
    const input = {};
    for (const name of names) input[name] = JSON.parse(await readFile(values[name], 'utf8'));
    const { checks, bounded } = readiness(input);
    for (const { name, pass, totals } of checks) console.log(`${pass ? 'pass' : 'fail'}  ${name}: ${totals}`);
    if (checks.some(item => !item.pass)) process.exitCode = 1;
    else if (output) await writeFile(output, JSON.stringify(bounded, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  } catch {
    process.stderr.write('The readiness check stopped. Check the file paths and contents.\n');
    process.exitCode = 1;
  }
}
