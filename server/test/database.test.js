import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import pg from 'pg';
import { guardAddress, setupLocal } from '../db/local.js';
import { connectionOptions, connectDatabase } from '../database.js';
import { admin, loginUrl, closeDatabase } from './support/database.js';

after(closeDatabase);
const name = 'bibref_test_0123456789abcdef';

test('the guard refuses remote, misnamed and foreign databases without naming them', async () => {
  const refused = [undefined, '', 'nonsense', `postgres://u:PASSWORD@db.example.com/${name}`,
    'postgres://u:PASSWORD@127.0.0.1/postgres', 'postgres://u:PASSWORD@127.0.0.1/bibref_test_1',
    `postgres://u:PASSWORD@postgres/${name}`, `postgres://u:PASSWORD@127.0.0.1/${name}?host=db.example.com`,
    'postgres://u:PASSWORD@db.example.com/bibref_local', `mysql://u:PASSWORD@127.0.0.1/${name}`];
  for (const address of refused) await assert.rejects(async () => setupLocal(address), error => {
    assert.match(error.message, /^Refusing to use this database/);
    assert.doesNotMatch(`${error.message}${error.stack}`, /PASSWORD|db\.example\.com/); return true;
  });
  for (const address of [`postgres://u@127.0.0.1/${name}`, `postgres://u@localhost:5/${name}`, 'postgres://u@postgres/bibref_local']) guardAddress(address);
});

test('the guard refuses a database holding another application before changing it', async () => {
  const before = await admin('select applied_at from bibref.setup');
  await admin('create schema other_application');
  try { await assert.rejects(setupLocal(process.env.TEST_DATABASE_URL), /something other than bibref/); }
  finally { await admin('drop schema other_application'); }
  await admin('create table public.other_table (id int)');
  try { await assert.rejects(setupLocal(process.env.TEST_DATABASE_URL), /something other than bibref/); }
  finally { await admin('drop table public.other_table'); }
  assert.deepEqual(await admin('select applied_at from bibref.setup'), before);
});

test('connection settings require verified encryption except for a local database outside Vercel', () => {
  const options = (address, env = {}) => connectionOptions({ BIBREF_DATABASE_URL: address, ...env });
  const remote = options('postgresql://role.ref:p%40ss@pooler.example.com:6543/postgres', { VERCEL: '1' });
  assert.equal(remote.ssl.rejectUnauthorized, true);
  assert.equal(remote.ssl.ca, fs.readFileSync(new URL('../certs/supabase-root-2021.crt', import.meta.url), 'utf8'));
  assert.equal(remote.password, 'p@ss'); assert.equal(remote.port, 6543); assert.equal(remote.user, 'role.ref');
  assert.equal(remote.max, 4); assert.equal(remote.connectionTimeoutMillis, 3000);
  for (const host of ['localhost', '127.0.0.1', 'postgres']) {
    assert.equal(options(`postgres://u@${host}/db`).ssl, false);
    assert.equal(options(`postgres://u@${host}/db`, { VERCEL: '1' }), null);
  }
  for (const query of ['sslmode=disable', 'sslmode=no-verify', 'ssl=0', 'sslrootcert=/x', 'host=127.0.0.1', 'uselibpqcompat=true']) {
    assert.equal(options(`postgres://u:p@pooler.example.com/db?${query}`), null);
  }
  for (const address of [undefined, '', 'x', 'redis://localhost', 'postgres://pooler.example.com/db', 'postgres://u:%zz@pooler.example.com/db']) {
    assert.equal(options(address), null);
  }
});

test('a server without the pinned certificate is refused before any credential is sent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bibref-tls-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost', '-keyout', `${dir}/key`, '-out', `${dir}/cert`], { stdio: 'ignore' });
  let received = '';
  const context = tls.createSecureContext({ key: fs.readFileSync(`${dir}/key`), cert: fs.readFileSync(`${dir}/cert`) });
  const server = net.createServer(socket => {
    socket.on('error', () => {});
    socket.once('data', () => { // The client asks for encryption first.
      socket.write('S');
      const secure = new tls.TLSSocket(socket, { isServer: true, secureContext: context });
      secure.on('error', () => {}); secure.on('data', data => { received += data.toString('latin1'); });
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const options = connectionOptions({ BIBREF_DATABASE_URL: 'postgres://private-user:private-password@pooler.example.com/db' });
    const client = new pg.Client({ ...options, host: 'localhost', port: server.address().port });
    client.on('error', () => {});
    await assert.rejects(client.connect(), /self-signed|certificate/i);
    assert.doesNotMatch(received, /private-user|private-password/);
  } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('only known functions can be called, and errors carry no detail', async () => {
  const run = connectDatabase({ BIBREF_DATABASE_URL: loginUrl });
  try {
    for (const [fn, args] of [['cleanup', []], ['ready; drop schema bibref', []], ['constructor', []], ['usage_read', [1]]]) {
      await assert.rejects(run(fn, args), { message: 'unknown_storage_call' });
    }
    await assert.rejects(run('usage_read', ['PRIVATE_VALUE', 'not a date', 1]), error => {
      assert.equal(error.code, 'storage_unavailable'); assert.equal(error.cause, undefined);
      assert.doesNotMatch(`${error.stack}${JSON.stringify(error)}`, /PRIVATE_VALUE|not a date|127\.0\.0\.1/); return true;
    });
    assert.equal((await run('usage_read', ['unused', '2026-01-01', 1])).occupiedSlots, 0, 'works again after an error');
  } finally { await run.close(); await run.close(); }
  await assert.rejects(run('usage_read', ['unused', '2026-01-01', 1]), { code: 'storage_unavailable' });
});
