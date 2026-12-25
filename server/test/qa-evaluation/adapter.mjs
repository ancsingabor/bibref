// Gives the evaluation a fresh, disposable database that uses the real cost tracking.
import { createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { reviewedPrices, SCHEMA_VERSION } from '../../qa/config.js';
import { corpusVersion } from '../../qa/startup.js';
import { createLedger } from '../../qa/store.js';

const ceiling = 700_000_000;
const origin = 'https://qa-evaluation.invalid';
const rehearsal = process.env.QA_EVALUATION_REHEARSAL === '1';
const file = name => readFile(new URL(name, import.meta.url), 'utf8');
const prices = JSON.parse(await file('prices.json'));
// Nothing is bought in a rehearsal, so an expired price review is acceptable there only.
if (rehearsal) Object.assign(prices, { version: 'rehearsal', reviewedAt: new Date(Date.now() - 1000).toISOString(),
  expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
export const price = reviewedPrices(prices);
if (!price) throw new Error('evaluation_price_unavailable');
// GitHub's "Re-run" button must not spend money twice.
if (!rehearsal && process.env.GITHUB_RUN_ATTEMPT !== '1') throw new Error('evaluation_rerun');

export const reports = [];

export async function createEvaluation() {
  const corpus = JSON.parse(await file('corpus.json'));
  if (corpusVersion(corpus) !== corpus.manifest.version) throw new Error('evaluation_corpus_identity');
  const order = new Map(JSON.parse(await file('cases.json')).map((item, index) => [item.id, index]));
  const providerKey = rehearsal ? 'rehearsal' : process.env.BIBREF_QA_PROVIDER_KEY?.trim();
  if (!providerKey) throw new Error('evaluation_secret_missing');
  const url = new URL(process.env.QA_EVALUATION_DATABASE_URL);
  if (url.hostname !== '127.0.0.1') throw new Error('evaluation_database_scope');
  const name = 'bibref_qa_evaluation_' + randomBytes(8).toString('hex');
  const server = new pg.Client({ connectionString: url.href });
  await server.connect();
  try {
    await server.query('CREATE DATABASE ' + name);
  } finally {
    await server.end();
  }
  url.pathname = '/' + name;
  const epoch = randomBytes(16).toString('hex');
  const bindingKey = randomBytes(32);
  const owner = new pg.Pool({ connectionString: url.href, max: 1 });
  const runtime = new pg.Pool({ connectionString: url.href, max: 2, options: '-c role=bibref_qa_runtime',
    connectionTimeoutMillis: 1500, query_timeout: 2500, statement_timeout: 1800, lock_timeout: 1500 });
  for (const pool of [owner, runtime]) pool.on('error', () => {});
  try {
    for (const migration of ['001-qa.sql', '002-runtime.sql', '003-reasons.sql']) await owner.query(await file('../../qa/migrations/' + migration));
    await owner.query(`INSERT INTO qa.control(id,enabled,epoch,schema_version,canonical_origin,corpus_version,price_version)
      VALUES (1,true,$1,$2,$3,$4,$5)`, [epoch, SCHEMA_VERSION, origin, corpus.manifest.version, price.version]);
    await owner.query(`INSERT INTO qa.month_ledger(month,epoch,ceiling)
      VALUES (date_trunc('month',now() AT TIME ZONE 'UTC')::date,$1,$2)`, [epoch, ceiling]);
  } catch (error) {
    await Promise.all([owner.end(), runtime.end()]);
    throw error;
  }
  return {
    corpus, providerKey, bindingKey,
    // Twenty visitors with three questions each stay within the real daily allowance.
    browserDigest: item => createHmac('sha256', bindingKey).update('visitor:' + Math.floor(order.get(item.id) / 3)).digest('base64url'),
    ledger: createLedger(runtime, { epoch, corpusVersion: corpus.manifest.version, origin, price,
      keys: { receipt: { version: 1, bytes: randomBytes(32) } } }),
    async close() {
      try {
        const { rows: [money] } = await owner.query('SELECT reserved,settled FROM qa.month_ledger');
        const { rows: [{ halt_reason: halted }] } = await owner.query('SELECT halt_reason FROM qa.control');
        const { rows } = await owner.query('SELECT status,reason,count(*)::int total FROM qa.operation GROUP BY status,reason ORDER BY status,reason');
        const { rows: reasons } = await owner.query('SELECT reason,sum(total)::int total FROM qa.withheld_reasons GROUP BY reason ORDER BY reason');
        reports.push({ reservedNanoUsd: Number(money.reserved), settledNanoUsd: Number(money.settled), halted,
          results: Object.fromEntries(rows.map(row => [row.reason ? row.status + ' ' + row.reason : row.status, row.total])),
          reasons: Object.fromEntries(reasons.map(row => [row.reason, row.total])) });
        console.log(JSON.stringify(reports.at(-1)));
      } finally {
        await Promise.all([owner.end(), runtime.end()]);
      }
    },
  };
}
