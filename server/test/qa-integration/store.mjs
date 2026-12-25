import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function checkConcurrentAdmission(first, second, request, stages) {
  const results = await Promise.all(Array.from({ length: 50 }, (_, index) =>
    (index % 2 ? first : second).admit({ ...request, id: randomUUID(), browser: randomUUID() }, stages)));
  assert.equal(results.filter(item => item.fence).length, 1, 'fixture ledger must have room for exactly one reservation');
  assert.ok(results.filter(item => !item.fence).every(item => item.code === 'budget'));
}

export async function checkDuplicateAdmission(first, second, request, stages) {
  const results = await Promise.all(Array.from({ length: 10 }, (_, index) =>
    (index % 2 ? first : second).admit(request, stages)));
  assert.equal(results.filter(item => item.fence).length, 1);
}

const previousMonth = "(date_trunc('month',now() AT TIME ZONE 'UTC')-interval '1 month')::date";
const currentMonth = "date_trunc('month',now() AT TIME ZONE 'UTC')::date";
const cheap = { generation: { input: 1, output: 1, maximumCost: 5n }, verification: { input: 1, output: 1, maximumCost: 5n } };
const declined = { status: 'abstained' };
const answered = { status: 'answered', fixture: 'answer' };
const newRequest = (change = {}) => ({ id: randomUUID(), browser: randomUUID(), binding: 'fixture', language: 'hu',
  expires: Date.now() + 900000, ...change });

// Each scenario starts from an empty ledger. `first` and `second` are separate
// service instances with separate pools; only `second` has the runtime role.
const scenarios = {
  async 'runtime role cannot bypass the transaction entry points'({ secondary }) {
    for (const sql of ['UPDATE qa.control SET enabled=false', 'SELECT * FROM qa.receipt',
      'INSERT INTO qa.month_ledger(month,epoch) VALUES(now(),1)', 'SELECT qa.reconcile(gen_random_uuid())',
      'SELECT * FROM qa.withheld_reasons', 'SELECT reason FROM qa.operation']) {
      await assert.rejects(secondary.query(sql), { code: '42501' }, sql);
    }
  },

  async 'fifty racing admissions fit exactly one reservation'({ first, second, state }) {
    await state.ceiling(10);
    await checkConcurrentAdmission(first, second, newRequest(), cheap);
    assert.deepEqual(await state.money(), { reserved: 10n, settled: 0n });
  },

  async 'an exact fit is admitted and one unit more is not'({ first, second, state }) {
    await state.ceiling(9);
    assert.equal((await first.admit(newRequest(), cheap)).code, 'budget');
    assert.deepEqual(await state.money(), { reserved: 0n, settled: 0n });
    await state.ceiling(10);
    assert.ok((await second.admit(newRequest(), cheap)).fence);
    assert.equal((await first.admit(newRequest(), { generation: { input: 1, output: 1, maximumCost: 1n } })).code, 'budget');
  },

  async 'ten identical submissions create one operation'({ first, second, state }) {
    await checkDuplicateAdmission(first, second, newRequest(), cheap);
    assert.equal(await state.count('operation'), 1);
    assert.deepEqual(await state.money(), { reserved: 10n, settled: 0n });
  },

  async 'one browser has one active operation and three answers a day'({ first, second, state }) {
    const browser = randomUUID();
    for (let answer = 1; answer <= 3; answer++) {
      const results = await Promise.all(Array.from({ length: 10 }, (_, index) =>
        (index % 2 ? first : second).admit(newRequest({ browser }), cheap)));
      const admitted = results.filter(item => item.fence);
      assert.equal(admitted.length, 1);
      assert.ok(results.filter(item => !item.fence).every(item => item.code === 'request_conflict'));
      assert.equal((await state.control()).active_count, 1);
      const finished = await first.finish(admitted[0], declined, 'empty_draft');
      assert.equal(finished.allowance.remaining, 3 - answer);
    }
    const denied = await second.admit(newRequest({ browser }), cheap);
    assert.equal(denied.code, 'daily_limit');
    const reset = new Date(denied.retryAt);
    assert.ok(reset > new Date() && reset - Date.now() <= 86_400_000 && reset.getTime() % 86_400_000 === 0);
    assert.ok((await second.admit(newRequest(), cheap)).fence, 'another browser is unaffected');
  },

  async 'two operations are active globally, including uncertain ones'({ first, second, state }) {
    const results = await Promise.all(Array.from({ length: 10 }, (_, index) =>
      (index % 2 ? first : second).admit(newRequest(), cheap)));
    const active = results.filter(item => item.fence);
    assert.equal(active.length, 2);
    assert.ok(results.filter(item => !item.fence).every(item => item.code === 'capacity'));
    for (const operation of active) {
      const token = await first.dispatch(operation, 'generation');
      await second.uncertain(operation, 'generation', token);
      await state.expireDeadline(operation);
      assert.equal(await state.reconcile(operation), false, 'unknown provider work must not be released');
    }
    assert.equal((await first.admit(newRequest(), cheap)).code, 'capacity');
    assert.deepEqual(await state.money(), { reserved: 20n, settled: 0n });
  },

  async 'replay returns the stored state and changed content conflicts'({ first, second, state, ledger }) {
    const request = newRequest();
    const operation = await first.admit(request, cheap);
    const replay = async status => {
      const result = await second.admit(request, cheap);
      assert.equal(result.status, status);
      assert.equal(result.fence, undefined);
      assert.equal((await second.admit({ ...request, binding: 'changed' }, cheap)).code, 'request_conflict');
      assert.equal((await second.admit({ ...request, browser: randomUUID() }, cheap)).code, 'not_found');
      assert.equal((await ledger({ corpusVersion: 'other' }).admit(request, cheap)).fence, undefined);
      assert.equal(await state.count('operation'), 1);
    };
    await replay('running');
    const generation = await first.dispatch(operation, 'generation');
    await replay('running');
    assert.equal(await second.dispatch(operation, 'verification'), null, 'verification waits for generation');
    assert.equal(await first.confirm(operation, 'generation', generation, 4n), true);
    assert.equal(await second.dispatch(operation, 'generation'), null, 'generation is never sent twice');
    const verification = await first.dispatch(operation, 'verification');
    await replay('running');
    assert.equal(await first.confirm(operation, 'verification', verification, 1n), true);
    assert.equal((await first.finish(operation, answered)).status, 'answered');
    await replay('answered');
    assert.equal((await second.receipt(request)).fixture, 'answer');
    assert.deepEqual(await state.money(), { reserved: 0n, settled: 5n });

    const other = newRequest();
    const unsure = await first.admit(other, cheap);
    await first.uncertain(unsure, 'generation', await first.dispatch(unsure, 'generation'));
    assert.equal((await second.admit(other, cheap)).status, 'uncertain');
  },

  async 'finishing twice settles once'({ first, second, state }) {
    const operation = await first.admit(newRequest(), cheap);
    await first.confirm(operation, 'generation', await first.dispatch(operation, 'generation'), 4n);
    assert.equal((await first.finish(operation, answered)).status, 'uncertain', 'an answer needs verification');
    const results = await Promise.all([first, second].map(item => item.finish(operation, declined, 'empty_draft')));
    assert.deepEqual(results.map(item => item.status).sort(), ['abstained', 'uncertain']);
    assert.deepEqual(await state.money(), { reserved: 0n, settled: 4n });
    assert.deepEqual(await state.day(operation), { completed: 1, reserved: 0 });
    assert.equal((await state.control()).active_count, 0);
    await state.expireDeadline(operation);
    assert.equal(await state.reconcile(operation), false);
    assert.deepEqual(await state.money(), { reserved: 0n, settled: 4n });
  },

  async 'a known failure keeps its cost and frees the daily slot'({ first, state }) {
    const operation = await first.admit(newRequest(), cheap);
    await first.confirm(operation, 'generation', await first.dispatch(operation, 'generation'), 3n);
    assert.equal((await first.finish(operation, { status: 'failed' })).allowance.remaining, 3);
    assert.deepEqual(await state.day(operation), { completed: 0, reserved: 0 });
    assert.deepEqual(await state.money(), { reserved: 0n, settled: 3n });
  },

  async 'every allowed result and reason is stored once with unchanged settlement'({ primary, first, second, state }) {
    const reasons = ['no_matching_source', 'size_limit', 'empty_draft', 'invalid_citation', 'failed_verification'];
    for (const [payload, reason, completed] of [...reasons.map(value => [declined, value, 1]),
      [{ status: 'failed' }, undefined, 0], [{ status: 'failed' }, 'size_limit', 0]]) {
      const request = newRequest();
      const operation = await first.admit(request, cheap);
      await first.confirm(operation, 'generation', await first.dispatch(operation, 'generation'), 1n);
      const finished = await second.finish(operation, payload, reason);
      assert.deepEqual([finished.status, finished.allowance.remaining], [payload.status, 3 - completed]);
      assert.deepEqual(await state.day(operation), { completed, reserved: 0 });
      const { rows: [row] } = await primary.query('SELECT reason FROM qa.operation WHERE id=$1', [operation.id]);
      assert.equal(row.reason, reason ?? null);
      const replayed = await second.receipt(request);
      assert.deepEqual(Object.keys(replayed).sort(), ['allowance', 'status'], 'a receipt never contains the reason');
    }
    assert.deepEqual(await state.money(), { reserved: 0n, settled: 7n });
    const { rows } = await primary.query('SELECT * FROM qa.withheld_reasons ORDER BY reason');
    assert.deepEqual(rows.map(row => [row.language, row.reason, row.total]),
      [...reasons].sort().map(value => ['hu', value, value === 'size_limit' ? '2' : '1']));
    assert.deepEqual(Object.keys(rows[0]), ['day', 'language', 'reason', 'total']);
  },

  async 'an invalid result and reason is refused and changes nothing'({ first, state }) {
    const operation = await first.admit(newRequest(), cheap);
    for (const stage of ['generation', 'verification']) await first.confirm(operation, stage, await first.dispatch(operation, stage), 1n);
    for (const [payload, reason] of [[answered, 'size_limit'], [declined], [declined, 'provider_failure'], [declined, 'question text'],
      [{ status: 'failed' }, 'empty_draft'], [{ status: 'failed' }, 'provider_failure']]) {
      assert.equal((await first.finish(operation, payload, reason)).status, 'uncertain', payload.status + ' ' + reason);
      assert.equal(await state.count('receipt'), 0);
      assert.deepEqual(await state.money(), { reserved: 10n, settled: 0n });
    }
    assert.equal((await first.finish(operation, answered)).status, 'answered');
    assert.equal(await state.count('withheld_reasons'), 0);
  },

  async 'an oversized receipt is not published or settled'({ first, state }) {
    const operation = await first.admit(newRequest(), cheap);
    assert.equal((await first.finish(operation, { status: 'abstained', text: 'x'.repeat(65536) }, 'empty_draft')).status, 'uncertain');
    assert.equal(await state.count('receipt'), 0);
    assert.deepEqual(await state.money(), { reserved: 10n, settled: 0n });
  },

  async 'a lost admission acknowledgment never authorizes a send'({ first, secondary, state, ledger }) {
    const request = newRequest();
    await assert.rejects(ledger({}, lostAcknowledgment(secondary)).admit(request, cheap), { message: 'accounting_unavailable' });
    assert.equal((await first.admit(request, cheap)).status, 'running');
    assert.equal(await state.count('operation'), 1);
    assert.deepEqual(await state.money(), { reserved: 10n, settled: 0n });
  },

  async 'a lost dispatch acknowledgment keeps the charge and blocks a resend'({ first, secondary, state, ledger }) {
    const operation = await first.admit(newRequest(), cheap);
    await assert.rejects(ledger({}, lostAcknowledgment(secondary)).dispatch(operation, 'generation'), { message: 'accounting_unavailable' });
    assert.equal(await first.dispatch(operation, 'generation'), null);
    await state.expireDeadline(operation);
    assert.equal(await state.reconcile(operation), false);
    assert.deepEqual(await state.money(), { reserved: 10n, settled: 0n });
  },

  async 'a crash before sending is released only by reconciliation'({ first, state }) {
    const operation = await first.admit(newRequest(), cheap);
    assert.equal(await state.reconcile(operation), false, 'a live operation cannot be reconciled');
    await state.expireDeadline(operation);
    assert.equal(await first.dispatch(operation, 'generation'), null, 'a late worker cannot send');
    assert.deepEqual(await state.money(), { reserved: 10n, settled: 0n });
    assert.equal(await state.reconcile(operation), true);
    assert.deepEqual(await state.money(), { reserved: 0n, settled: 0n });
    assert.equal((await state.control()).active_count, 0);
  },

  async 'a crash after sending keeps the charge until usage is confirmed'({ first, second, state }) {
    const operation = await first.admit(newRequest(), cheap);
    const token = await first.dispatch(operation, 'generation');
    assert.equal(await first.dispatch({ ...operation, fence: randomUUID() }, 'generation'), null);
    await state.expireDeadline(operation);
    assert.equal(await state.reconcile(operation), false);
    assert.equal(await second.confirm(operation, 'generation', randomUUID(), 1n), false, 'a wrong token settles nothing');
    assert.equal(await state.reconcile(operation), false);
    assert.equal(await second.confirm(operation, 'generation', token, 5n), false, 'a late result cannot continue');
    assert.equal(await second.confirm(operation, 'generation', token, 1n), false);
    assert.equal((await second.finish(operation, answered)).status, 'uncertain');
    assert.equal(await state.reconcile(operation), true);
    assert.equal(await state.reconcile(operation), false);
    assert.deepEqual(await state.money(), { reserved: 0n, settled: 5n });
  },

  async 'a restored epoch fences every old worker'({ primary, first, state }) {
    const operation = await first.admit(newRequest(), cheap);
    const token = await first.dispatch(operation, 'generation');
    await primary.query('UPDATE qa.control SET epoch=$1', [randomUUID()]);
    assert.equal(await first.dispatch(operation, 'verification'), null);
    assert.equal(await first.confirm(operation, 'generation', token, 1n), false);
    assert.equal((await first.finish(operation, { status: 'failed' })).status, 'uncertain');
    assert.equal((await first.admit(newRequest(), cheap)).code, 'unavailable');
    assert.deepEqual(await state.money(), { reserved: 10n, settled: 0n });
  },

  async 'usage above the reviewed bound halts admission and dispatch'({ first, second, state }) {
    const waiting = await second.admit(newRequest(), cheap);
    const operation = await first.admit(newRequest(), cheap);
    const token = await first.dispatch(operation, 'generation');
    assert.equal(await first.confirm(operation, 'generation', token, 6n), false);
    assert.equal((await state.control()).halt_reason, 'provider_usage_bound');
    assert.equal(await second.dispatch(waiting, 'generation'), null);
    assert.equal((await second.admit(newRequest(), cheap)).code, 'unavailable');
    assert.deepEqual(await state.money(), { reserved: 20n, settled: 0n });
  },

  async 'missing activation state denies admission'({ primary, first, state, ledger }) {
    const deny = async (code, item = first, request = newRequest()) => {
      assert.equal((await item.admit(request, cheap)).code, code);
      assert.equal(await state.count('operation'), 0);
    };
    await deny('unavailable', ledger({ price: { ...state.config.price, expires: Date.now() - 1000 } }));
    await deny('unavailable', ledger({ price: { ...state.config.price, version: 'other' } }));
    await deny('unavailable', ledger({ price: { ...state.config.price, maximumCost: 9n } }));
    await deny('unavailable', ledger({ origin: 'https://other.invalid' }));
    await deny('request_expired', first, newRequest({ expires: Date.now() - 1000 }));
    await primary.query('UPDATE qa.control SET receipt_slots=1000');
    await deny('capacity');
    await primary.query('UPDATE qa.control SET receipt_slots=0,enabled=false');
    await deny('unavailable');
    await primary.query('DELETE FROM qa.control');
    await assert.rejects(first.admit(newRequest(), cheap), { message: 'accounting_unavailable' });
    const outage = ledger({}, { query: async () => { throw new Error('database-password-sentinel'); } });
    await assert.rejects(outage.admit(newRequest(), cheap), error => {
      assert.doesNotMatch(String(error.stack), /sentinel/);
      return error.message === 'accounting_unavailable';
    });
  },

  async 'a new month opens once and a missing month halts'({ primary, first, second, state }) {
    await primary.query('DELETE FROM qa.month_ledger');
    assert.equal((await first.admit(newRequest(), cheap)).code, 'unavailable');
    assert.equal((await state.control()).halt_reason, 'missing_month');
    await primary.query(`UPDATE qa.control SET halt_reason=NULL,last_month=${currentMonth}`);
    assert.equal((await first.admit(newRequest(), cheap)).code, 'unavailable', 'a lost current month is never zero usage');
    await primary.query(`UPDATE qa.control SET halt_reason=NULL,last_month=${previousMonth}`);
    const results = await Promise.all([first, second].map(item => item.admit(newRequest(), cheap)));
    assert.ok(results.every(item => item.fence));
    const { rows } = await primary.query('SELECT ceiling,reserved FROM qa.month_ledger');
    assert.deepEqual(rows, [{ ceiling: '10000000000', reserved: '20' }]);
  },

  async 'settlement after rollover uses the original day and month'({ primary, first, state }) {
    const operation = await first.admit(newRequest(), cheap);
    const token = await first.dispatch(operation, 'generation');
    // Recreate an admission made in the previous period.
    await primary.query(`INSERT INTO qa.month_ledger(month,epoch,reserved) VALUES(${previousMonth},$1,10)`, [state.config.epoch]);
    await primary.query(`UPDATE qa.month_ledger SET reserved=0 WHERE month=${currentMonth}`);
    await primary.query('UPDATE qa.browser_day SET day=day-1');
    await primary.query(`UPDATE qa.operation SET day=day-1,month=${previousMonth}`);
    assert.equal(await first.confirm(operation, 'generation', token, 2n), true);
    assert.equal((await first.finish(operation, declined, 'empty_draft')).status, 'abstained');
    const { rows } = await primary.query('SELECT reserved,settled FROM qa.month_ledger ORDER BY month');
    assert.deepEqual(rows, [{ reserved: '0', settled: '2' }, { reserved: '0', settled: '0' }]);
    const next = await first.admit(newRequest({ browser: operation.browser }), cheap);
    assert.equal((await first.finish(next, declined, 'empty_draft')).allowance.remaining, 2, 'yesterday does not consume today');
  },

  async 'expired receipts are unreadable, cleaned up and never re-admitted'({ primary, first, second, state }) {
    const request = newRequest();
    const operation = await first.admit(request, cheap);
    await first.finish(operation, declined, 'empty_draft');
    await primary.query("UPDATE qa.operation SET expires_at=now()-interval '1 second'");
    await primary.query("UPDATE qa.receipt SET expires_at=now()-interval '1 second'");
    assert.equal((await second.receipt(request)).code, 'request_expired', 'expiry applies before cleanup');
    await second.cleanup();
    assert.equal(await state.count('receipt'), 0);
    assert.equal((await state.control()).receipt_slots, 0);
    const { rows: [row] } = await primary.query('SELECT binding FROM qa.operation');
    assert.equal(row.binding, null);
    assert.equal((await first.admit(request, cheap)).code, 'request_expired');
    assert.equal(await state.count('operation'), 1);
  },

  async 'unresolved work halts admission before identity cleanup'({ primary, first, second, state }) {
    const request = newRequest();
    const operation = await first.admit(request, cheap);
    const token = await first.dispatch(operation, 'generation');
    await first.uncertain(operation, 'generation', token);
    await state.expireDeadline(operation);
    await primary.query('UPDATE qa.operation SET day=day-2');
    await primary.query('UPDATE qa.browser_day SET day=day-2');
    assert.equal((await second.admit(newRequest(), cheap)).code, 'unavailable');
    assert.equal((await state.control()).halt_reason, 'identity_expiry');
    await primary.query('UPDATE qa.control SET halt_reason=NULL');
    await second.cleanup();
    const control = await state.control();
    assert.deepEqual([control.halt_reason, control.active_count], ['identity_expiry', 1]);
    const { rows: [row] } = await primary.query('SELECT browser FROM qa.operation');
    assert.equal(row.browser, null);
    assert.equal(await state.count('browser_day'), 0);
    assert.equal((await first.receipt(request)).code, 'not_found');
    assert.deepEqual(await state.money(), { reserved: 10n, settled: 0n });
    await first.confirm(operation, 'generation', token, 5n);
    assert.equal(await state.reconcile(operation), true);
    assert.deepEqual(await state.money(), { reserved: 0n, settled: 5n });
    assert.equal(await state.count('receipt'), 0, 'reconciliation cannot resurrect a draft');
  },

  async 'the network window allows ten per minute across key rotation'({ primary, secondary, first, second, state }) {
    const key = Buffer.alloc(32, 4);
    const results = await Promise.all(Array.from({ length: 12 }, (_, index) =>
      (index % 2 ? first : second).network(key, '192.0.2.10')));
    assert.equal(results.filter(Boolean).length, 10);
    const { rows: [{ utc_day: day }] } = await primary.query('SELECT floor(extract(epoch FROM clock_timestamp())/86400)::bigint utc_day');
    const rotated = async () => (await secondary.query('SELECT qa.runtime_network($1,$2,$3,false) result',
      ['current-day-fixture', 'previous-day-fixture', day])).rows[0].result;
    await primary.query(`INSERT INTO qa.network_window(digest,seen_at)
      SELECT 'previous-day-fixture',clock_timestamp()-interval '1 second' FROM generate_series(1,10)`);
    assert.equal(await rotated(), false);
    await primary.query("UPDATE qa.network_window SET seen_at=clock_timestamp()-interval '61 seconds' WHERE digest='previous-day-fixture'");
    assert.equal(await rotated(), true);
    await primary.query("UPDATE qa.network_window SET seen_at=clock_timestamp()-interval '25 hours'");
    await second.cleanup();
    assert.equal(await state.count('network_window'), 0);
  },
};

// Before 003-reasons.sql a finished question has a receipt and no reason.
async function checkUpgrade({ primary, secondary, createLedger, migrate }) {
  const config = { epoch: randomUUID(), corpusVersion: 'fixture', origin: 'https://fixture.invalid',
    price: { version: 'fixture', expires: Date.now() + 180000, maximumCost: 10n, model: 'fixture' },
    keys: { receipt: { version: 1, bytes: Buffer.alloc(32, 3) } } };
  await primary.query(`INSERT INTO qa.control(id,enabled,epoch,schema_version,canonical_origin,corpus_version,price_version)
    VALUES (1,true,$1,1,$2,$3,$4)`, [config.epoch, config.origin, config.corpusVersion, config.price.version]);
  await primary.query(`INSERT INTO qa.month_ledger(month,epoch,ceiling) VALUES(${currentMonth},$1,1000)`, [config.epoch]);
  const ledger = createLedger(secondary, config);
  const oldLedger = createLedger({ query: (sql, args) => sql.includes('runtime_finish')
    ? secondary.query('SELECT qa.runtime_finish($1,$2,$3,$4,$5,$6) result', args.slice(0, 6)) : secondary.query(sql, args) }, config);
  const saved = { status: 'abstained', fixture: 'saved before the upgrade' };
  const old = newRequest();
  assert.equal((await oldLedger.finish(await oldLedger.admit(old, cheap), saved)).status, 'abstained');
  const open = await ledger.admit(newRequest(), cheap);
  await assert.rejects(ledger.finish(open, declined, 'empty_draft'), { message: 'accounting_unavailable' }, 'a new server needs the new schema');
  await migrate('003-reasons.sql');
  const { fixture, status } = await ledger.receipt(old);
  assert.deepEqual({ status, fixture }, saved);
  assert.equal((await ledger.finish(open, declined, 'empty_draft')).status, 'abstained');
  const { rows } = await primary.query('SELECT schema_version FROM qa.control');
  assert.deepEqual(rows, [{ schema_version: 2 }]);
  const { rows: totals } = await primary.query('SELECT reason,total FROM qa.withheld_reasons');
  assert.deepEqual(totals, [{ reason: 'empty_draft', total: '1' }], 'an older result keeps no reason');
  await assert.rejects(oldLedger.finish(open, saved), { message: 'accounting_unavailable' }, 'the old function is gone');
  await assert.rejects(primary.query('UPDATE qa.control SET schema_version=1'), { code: '23514' });
  await primary.query('TRUNCATE qa.receipt,qa.dispatch,qa.operation,qa.browser_day,qa.month_ledger,qa.control');
}

// The primary commits the call, but its acknowledgment never arrives.
const lostAcknowledgment = pool => ({ async query(sql, parameters) {
  await pool.query(sql, parameters);
  throw new Error('lost acknowledgment');
} });

async function runIntegration() {
  const { Pool } = await import('pg');
  const { createLedger } = await import('../../qa/store.js');
  const { readFile } = await import('node:fs/promises');
  const url = new URL(process.env.QA_TEST_DATABASE_URL);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      !/^\/bibref_qa_test_[a-f0-9]{16,}$/.test(url.pathname)) throw new Error('Use a fresh, dedicated local fixture database');
  const primary = new Pool({ connectionString: url.href, max: 3 });
  const secondary = new Pool({ connectionString: url.href, max: 3, options: '-c role=bibref_qa_runtime' });
  try {
    const { rows: [existing] } = await primary.query("SELECT to_regnamespace('qa') AS schema");
    if (existing.schema) throw new Error('Fixture database must be empty');
    const migrate = async migration =>
      primary.query(await readFile(new URL('../../qa/migrations/' + migration, import.meta.url), 'utf8'));
    await migrate('001-qa.sql');
    await migrate('002-runtime.sql');
    await checkUpgrade({ primary, secondary, createLedger, migrate });
    assert.equal((await secondary.query('SELECT count(*) FROM qa.runtime_control()')).rows[0].count, '0');
    let failed = 0;
    for (const [name, scenario] of Object.entries(scenarios)) {
      const config = {
        epoch: randomUUID(), corpusVersion: 'fixture', origin: 'https://fixture.invalid',
        price: { version: 'fixture', expires: Date.now() + 180000, maximumCost: 10n, model: 'fixture' },
        keys: { receipt: { version: 1, bytes: Buffer.alloc(32, 3) } },
      };
      await primary.query(`TRUNCATE qa.receipt,qa.dispatch,qa.operation,qa.browser_day,
        qa.month_ledger,qa.network_window,qa.control`);
      await primary.query(`INSERT INTO qa.control(id,enabled,epoch,schema_version,canonical_origin,corpus_version,price_version)
        VALUES (1,true,$1,2,$2,$3,$4)`, [config.epoch, config.origin, config.corpusVersion, config.price.version]);
      await primary.query(`INSERT INTO qa.month_ledger(month,epoch,ceiling) VALUES(${currentMonth},$1,1000)`, [config.epoch]);
      const ledger = (change = {}, pool = secondary) => createLedger(pool, { ...config, ...change });
      const state = {
        config,
        ceiling: value => primary.query('UPDATE qa.month_ledger SET ceiling=$1', [value]),
        control: async () => (await primary.query('SELECT * FROM qa.control')).rows[0],
        count: async table => Number((await primary.query('SELECT count(*) FROM qa.' + table)).rows[0].count),
        money: async () => {
          const { rows: [row] } = await primary.query('SELECT sum(reserved) reserved,sum(settled) settled FROM qa.month_ledger');
          return { reserved: BigInt(row.reserved), settled: BigInt(row.settled) };
        },
        day: async operation => (await primary.query('SELECT completed,reserved FROM qa.browser_day WHERE browser=$1', [operation.browser])).rows[0],
        expireDeadline: operation => primary.query("UPDATE qa.operation SET deadline_at=now()-interval '1 second' WHERE id=$1", [operation.id]),
        reconcile: async operation => (await primary.query('SELECT qa.reconcile($1) result', [operation.id])).rows[0].result,
      };
      try {
        await scenario({ primary, secondary, first: createLedger(primary, config), second: ledger(), state, ledger });
      } catch (error) {
        failed++;
        console.error('FAILED: ' + name + '\n', error);
      }
    }
    const total = Object.keys(scenarios).length;
    console.log(`${total - failed}/${total} PostgreSQL scenarios passed`);
    if (failed) process.exitCode = 1;
  } finally {
    await Promise.all([primary.end(), secondary.end()]);
  }
}

if (process.argv[1] && process.argv[1].endsWith('/qa-integration/store.mjs')) await runIntegration();
