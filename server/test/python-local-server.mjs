// Dedicated local acceptance server. Never use production storage credentials.
import fs from 'node:fs';
import { testStore } from './support/database.js';
import { createApp } from '../app.js';

// The database guard refuses anything but a local disposable database.
if (process.env.VERCEL) throw new Error('Use TEST_DATABASE_URL with a local disposable database');
// This suite deliberately batches many operations and UI requests from one IP.
// Exercise rate enforcement in isolated store/API tests, not incidental E2E traffic.
const store = testStore({ requestRate: 1000 });
const manifest = JSON.parse(fs.readFileSync(process.env.BIBREF_MANIFEST || '/opt/bibref/manifest.json', 'utf8'));
createApp({ store, manifest, pythonEnabled: true, secret: 'local-python-acceptance-only-'.repeat(3),
  bin: '/usr/local/bin/bibref', cwd: '/opt/bibref' }).listen(process.env.PORT || 80, '0.0.0.0');
console.log(JSON.stringify({ event: 'local_python_ready', namespace: store.prefix }));
