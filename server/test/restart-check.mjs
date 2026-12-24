// Saves a session on the local site, then finds it again after a restart.
// Usage: node restart-check.mjs save|verify
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const base = 'http://127.0.0.1:8090', file = path.join(os.tmpdir(), 'bibref-restart-check.json');
for (let i = 0; ; i++) {
  try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {}
  assert.ok(i < 60, 'The local site did not start'); await new Promise(resolve => setTimeout(resolve, 1000));
}
const request = async (url, cookie, method = 'GET', body) => {
  const response = await fetch(base + url, { method, headers: { Origin: base, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body && JSON.stringify(body) });
  assert.ok(response.ok, `${url}: HTTP ${response.status}`); return response;
};
if (process.argv[2] === 'save') {
  const created = await request('/api/sessions', undefined, 'POST', {}), cookie = created.headers.get('set-cookie').split(';')[0];
  const root = `/api/sessions/${(await created.json()).id}`;
  const text = await (await request(`${root}/commands`, cookie, 'POST', { requestId: randomUUID(), revision: 0, command: 'lookup1 LXX Genesis 1:1' })).text();
  assert.match(text, /"type":"completed"/);
  const saved = await (await request(root, cookie)).json();
  assert.ok(saved.state.text[0]); fs.writeFileSync(file, JSON.stringify({ root, cookie, saved }), { mode: 0o600 });
} else {
  const { root, cookie, saved } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const now = await (await request(root, cookie)).json();
  assert.deepEqual(now, saved);
  await request(root, cookie, 'DELETE', {}); fs.rmSync(file);
}
console.log(`Restart check: ${process.argv[2]} passed.`);
