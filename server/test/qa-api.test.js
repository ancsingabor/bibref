import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeQuestion } from '../qa/api.js';

test('normalizes NFC before binding and rejects oversized code point input', () => {
  assert.equal(normalizeQuestion('  a\u0301  '), 'á');
  assert.equal(normalizeQuestion('𐌰'.repeat(4000)).length, 8000);
  assert.equal(normalizeQuestion('𐌰'.repeat(4001)), null);
  assert.equal(normalizeQuestion('a\0b'), null);
  assert.equal(normalizeQuestion('\ud800'), null);
});

import { createServer } from 'node:http';
import { once } from 'node:events';
import { fixtureServer } from './qa-local-server.mjs';

test('origin, receipt owner, ticket binding and malformed JSON are enforced', async t => {
  let handler;
  const server = createServer((req, res) => handler(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  handler = fixtureServer({ origin });
  const post = (path, body, extra = {}) => fetch(origin + '/api/qa/' + path, {
    method: 'POST', headers: { origin, 'content-type': 'application/json', ...extra },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  assert.equal((await post('requests', { language: 'hu' }, { origin: 'https://attacker.invalid' })).status, 403);
  assert.equal((await post('requests', '{')).status, 400);
  const ticket = await post('requests', { language: 'hu' });
  assert.equal(ticket.status, 201);
  const cookie = ticket.headers.get('set-cookie').split(';')[0];
  const { requestId, ticket: proof } = await ticket.json();
  const input = { requestId, ticket: proof, language: 'hu', question: 'Mire utalhat a jel?' };
  assert.equal((await post('questions', input)).status, 404);
  assert.equal((await post('questions', { ...input, language: 'en' }, { cookie })).status, 409);
  const answer = await post('questions', input, { cookie });
  assert.equal((await answer.json()).status, 'answered');
  assert.equal((await post('questions', { ...input, question: 'Different' }, { cookie })).status, 409);
  const receipt = '/api/qa/requests/' + requestId + '?language=hu';
  assert.equal((await fetch(origin + receipt)).status, 404);
  assert.equal((await fetch(origin + receipt, { headers: { cookie } })).status, 200);
});

test('accounting outages return localized categories and scrub private details', async t => {
  let handler;
  const server = createServer((req, res) => handler(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  handler = fixtureServer({ origin, ledger: {
    network: () => { throw new Error('database-password-sentinel'); },
  } });
  const response = await fetch(origin + '/api/qa/requests?language=hu', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{"language":"hu"}',
  });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const payload = await response.json();
  assert.equal(payload.code, 'unavailable');
  assert.equal(payload.language, 'hu');
  assert.match(payload.message, /jelenleg nem érhető el/);
  assert.doesNotMatch(JSON.stringify(payload), /database-password-sentinel/);
});

import { fakeClock, fixtureLedger } from './fixtures/qa/doubles.js';
import { createHash } from 'node:crypto';
import { article, fixtureProvider } from './fixtures/qa/article.js';

async function apiFixture(t, overrides = {}) {
  let handler;
  const server = createServer((req, res) => handler(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const clock = fakeClock();
  const ledger = { ...fixtureLedger(clock), ...overrides.ledger };
  const base = fixtureProvider();
  const sent = [];
  const provider = { ...base, invoke(...args) { sent.push(args[0]); return (overrides.invoke ?? base.invoke)(...args); } };
  const use = options => { handler = fixtureServer({ origin, clock, ledger, provider, ...options }); };
  use();
  const post = (path, body, headers = {}) => fetch(origin + '/api/qa/' + path, { method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body) });
  const ticket = async (language = 'en', headers = {}) => {
    const response = await post('requests', { language }, headers);
    assert.equal(response.status, 201);
    const cookie = response.headers.get('set-cookie').split(';')[0];
    const { requestId, ticket: proof } = await response.json();
    return { cookie, input: { requestId, ticket: proof, language, question: 'Can a sign refer beyond its material form?' } };
  };
  const get = (id, cookie) => fetch(origin + '/api/qa/requests/' + id + '?language=en', { headers: cookie ? { cookie } : {} });
  return { origin, clock, sent, use, post, ticket, get };
}

test('invalid submissions never reach the provider and a valid control still succeeds', async t => {
  const { post, ticket, get, sent } = await apiFixture(t);
  const { cookie, input } = await ticket();
  const other = await ticket();
  const flip = value => value.slice(0, -2) + (value.endsWith('AA') ? 'BB' : 'AA');
  const send = (change, headers = { cookie }) => post('questions', { ...input, ...change }, headers);
  const cases = [
    ['forged cookie', 404, () => send({}, { cookie: flip(cookie) })],
    ['duplicate cookies', 404, () => send({}, { cookie: cookie + '; ' + cookie })],
    ['another owner', 404, () => send({}, { cookie: other.cookie })],
    ['forged ticket', 404, () => send({ ticket: flip(input.ticket) })],
    ['another request ID', 404, () => send({ requestId: other.input.requestId })],
    ['malformed ID', 400, () => send({ requestId: '../../etc/passwd' })],
    ['unknown language', 400, () => send({ language: 'la' })],
    ['extra field', 400, () => send({ model: 'expensive' })],
    ['missing question', 400, () => send({ question: undefined })],
    ['blank question', 400, () => send({ question: ' \n ' })],
    ['4,001 characters', 400, () => send({ question: 'a'.repeat(4001) })],
    ['oversized body', 413, () => send({ question: 'a'.repeat(21 * 1024) })],
    ['array body', 400, () => post('questions', [], { cookie })],
    ['non-JSON body', 415, () => post('questions', 'question=x', { cookie, 'content-type': 'text/plain' })],
    ['compressed body', 415, () => post('questions', input, { cookie, 'content-encoding': 'gzip' })],
    ['missing origin', 403, () => send({}, { cookie, origin: '' })],
  ];
  for (const [name, status, run] of cases) {
    const response = await run();
    assert.equal(response.status, status, name);
    assert.ok((await response.json()).code, name);
  }
  assert.equal((await get(input.requestId, cookie)).status, 404, 'a denial created state');
  assert.deepEqual(sent, []);
  const answer = await send({ question: '𐌰'.repeat(10) + ' sign' });
  assert.equal((await answer.json()).status, 'answered');
  assert.deepEqual(sent, ['generation', 'verification']);
  const foreign = await get(input.requestId, other.cookie);
  const unknown = await get('00000000-0000-4000-8000-000000000000', other.cookie);
  assert.equal(foreign.status, 404);
  assert.deepEqual(await foreign.json(), await unknown.json(), 'ownership must not reveal existence');
});

test('expired tickets cannot start work but still replay an owned receipt', async t => {
  const { clock, post, ticket, sent } = await apiFixture(t);
  const used = await ticket();
  assert.equal((await post('questions', used.input, { cookie: used.cookie })).status, 200);
  const unused = await ticket('en', { cookie: used.cookie });
  clock.advance(900_001);
  const before = sent.length;
  assert.equal((await post('questions', unused.input, { cookie: used.cookie })).status, 410);
  assert.equal((await (await post('questions', used.input, { cookie: used.cookie })).json()).status, 'answered');
  assert.equal(sent.length, before);
});

test('a ticket for a replaced corpus is denied without provider work', async t => {
  const { use, post, ticket, sent } = await apiFixture(t);
  const { cookie, input } = await ticket();
  use({ version: 'synthetic-v2' });
  const response = await post('questions', input, { cookie });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'unavailable');
  assert.deepEqual(sent, []);
});

test('after the source changes, references resolve only to the current text', async t => {
  const { use, post, ticket } = await apiFixture(t);
  const old = await ticket();
  const text = 'A changed source says that a sign can point beyond its own material form.';
  const current = { ...article, sections: article.sections.map(section => section.role === 'respondeo'
    ? { ...section, text, hash: createHash('sha256').update(text).digest('hex') } : section) };
  use({ version: 'synthetic-v2', articles: [current] });
  assert.equal((await post('questions', old.input, { cookie: old.cookie })).status, 503);
  const { cookie, input } = await ticket();
  const result = await (await post('questions', input, { cookie })).json();
  assert.deepEqual(result.citations.map(item => item.spans.map(span => span.text)), [[text]]);
  assert.equal(result.corpusVersion, 'synthetic-v2');
});

test('forwarded addresses cannot bypass ten submissions per minute', async t => {
  let window = [];
  const { clock, post, ticket, sent } = await apiFixture(t, { ledger: {
    network(_key, ip, bucket) {
      window = window.filter(item => item.at > clock.now() - 60000);
      if (window.filter(item => item.ip === ip && item.bucket === bucket).length >= (bucket === 'general' ? 120 : 10)) return false;
      window.push({ ip, bucket, at: clock.now() });
      return true;
    },
  } });
  const { cookie, input } = await ticket('en', { 'x-forwarded-for': '198.51.100.1' });
  for (let index = 2; index <= 10; index++) await ticket('en', { 'x-forwarded-for': '198.51.100.' + index });
  const denied = await post('questions', input, { cookie, 'x-forwarded-for': '198.51.100.99' });
  assert.equal(denied.status, 429);
  assert.equal((await denied.json()).code, 'network_limit');
  assert.deepEqual(sent, []);
  clock.advance(60_001);
  assert.equal((await post('questions', input, { cookie })).status, 200);
});

test('failures expose no question, source, provider or credential text in responses or logs', async t => {
  const { post, ticket } = await apiFixture(t, {
    invoke() { throw new Error('provider-key-sentinel'); },
    ledger: { uncertain() { throw new Error('database-password-sentinel'); } },
  });
  const { cookie, input } = await ticket();
  const captured = [];
  const restore = [process.stdout, process.stderr].map(stream => {
    const write = stream.write;
    stream.write = (chunk, ...rest) => { captured.push(String(chunk)); return write.call(stream, chunk, ...rest); };
    return () => { stream.write = write; };
  });
  let response;
  try {
    response = await post('questions', { ...input, question: 'question-sentinel sign' }, { cookie });
    captured.push(await response.text(), JSON.stringify([...response.headers]));
  } finally {
    restore.forEach(run => run());
  }
  assert.equal(response.status, 503);
  assert.doesNotMatch(captured.join('\n'), /sentinel|refer beyond/);
});
