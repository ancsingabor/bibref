import { randomUUID } from 'node:crypto';
import { connectDatabase } from './database.js';

export class ApiError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}
export const defaults = Object.freeze({
  sessionTTL: 604800, maxHistory: 100, transcriptBytes: 2 * 1024 * 1024,
  slotBytes: 2304 * 1024, storageBytes: 200 * 1024 * 1024,
  commandBytes: 65536, outputBytes: 2 * 1024 * 1024,
  commandMs: 720000, dailyMs: 3600000, concurrency: 2,
  commandRate: 30, sessionRate: 30, sessionIpRate: 120, requestRate: 120,
});
export const initialState = () => ({ text: ['', ''], textset: [false, false], colors: true, diagram: 'svg', maxresults: 100 });

// Never fails: without usable storage every call reports storage_unavailable, and the
// first call after recovery works again.
export async function connectStore(env = process.env, config = {}) {
  return new Store(connectDatabase(env), config);
}

const day = time => new Date(time).toISOString().slice(0, 10);

export class Store {
  constructor(run, config = {}) {
    this.run = run;
    this.config = { ...defaults, ...config };
    this.prefix = config.prefix || `bibref:${process.env.BIBREF_NAMESPACE || process.env.VERCEL_ENV || 'development'}`;
    // Budgets and quotas are shared by preview and production, sessions are not.
    this.global = config.global || 'bibref:limits';
  }
  check(result) {
    if (result.error) throw new ApiError(result.error, ({ not_found: 404, busy: 409, stale_revision: 409,
      incompatible_version: 409, closed: 410, storage_full: 503, daily_budget: 429,
      capacity: 429, rate_limit: 429, lease_lost: 409 })[result.error] || 400);
    return result;
  }
  async usage(now = Date.now()) {
    const today = day(now), metrics = await this.run('usage_read', [this.global, today, now]);
    return { serverTime: now, resetAt: Date.parse(`${today}T00:00:00Z`) + 86400000,
      slotLimit: this.config.concurrency, dailyLimitMs: this.config.dailyMs,
      commandMs: this.config.commandMs, occupiedSlots: metrics.occupiedSlots,
      consumedMs: Math.max(0, metrics.chargedMs - metrics.reservedMs), reservedMs: metrics.reservedMs,
      remainingMs: Math.max(0, this.config.dailyMs - metrics.chargedMs), activeBrowsers: metrics.activeBrowsers };
  }
  async activity(browserId, now = Date.now()) {
    // Anonymous, bounded, short-lived records; never use owner/session IDs or IPs here.
    await this.run('activity_touch', [this.global, browserId, now]);
  }
  async rate(identity, category, sessionIp) {
    const limits = { commands: [this.config.commandRate, 60], sessions: [this.config.sessionRate, 3600],
      sessionIps: [this.config.sessionIpRate, 3600], requests: [this.config.requestRate, 60],
      pythonStarts: [5, 3600], pythonOperations: [120, 60] };
    // Both session windows are checked before either is counted, so browser rejections
    // cannot consume the shared network allowance.
    const categories = category === 'sessions' && sessionIp ? [category, 'sessionIps'] : [category];
    const buckets = categories.map(name => name === 'sessions' ? `${this.prefix}:rate:sessions:owner:${identity}` :
      `${this.global}:rate:${name}:${name === 'sessionIps' ? sessionIp : identity}`);
    const result = await this.run('rate_take', [buckets, categories.map(name => limits[name][0]),
      categories.map(name => limits[name][1] * 1000), categories, Date.now()]);
    if (result.error) {
      const error = new ApiError('rate_limit', 429);
      error.retryAfter = result.retryAfter;
      error.rateLimit = result.rateLimit;
      throw error;
    }
    return result;
  }
  async create(owner, version) {
    const id = randomUUID(), now = Date.now(), c = this.config;
    const session = { id, owner, version, revision: 0, state: initialState(), history: [], createdAt: now, lastActiveAt: now, closed: false };
    this.check(await this.run('session_create', [this.prefix, this.global, id, owner, version,
      JSON.stringify(session.state), now, c.sessionTTL * 1000, c.slotBytes, c.storageBytes]));
    return session;
  }
  async get(id, owner, touch = true) {
    return this.check(await this.run('session_get', [this.prefix, id, owner, Date.now(), touch ? this.config.sessionTTL * 1000 : null]));
  }
  async claim(id, owner, revision, requestId, command, version, maxDeadline = Infinity) {
    const now = Date.now(), c = this.config, token = randomUUID();
    const reservedMs = Math.max(1, Math.min(c.commandMs, maxDeadline - now));
    const job = { requestId, token, command, startedAt: now, deadline: now + reservedMs, reservedMs };
    // The command is kept as JSON text so that every character survives unchanged.
    const result = this.check(await this.run('command_claim', [this.prefix, this.global, id, owner, revision,
      requestId, JSON.stringify(command), version, token, now, reservedMs, day(now), c.concurrency, c.dailyMs,
      c.sessionTTL * 1000, c.slotBytes]));
    return { ...result, job };
  }
  async poll(id, job) {
    return this.run('command_poll', [this.prefix, id, job.token, Date.now()]);
  }
  async cancel(id, owner, requestId) {
    return this.check(await this.run('command_cancel', [this.prefix, id, owner, requestId, Date.now()]));
  }
  async finish(id, session, job, record, state, closed = false) {
    const c = this.config;
    record.revision = session.revision + 1;
    if (Buffer.byteLength(JSON.stringify([record])) > c.transcriptBytes) {
      record.events = [{ type: 'output', kind: 'text', text: 'Output was delivered live but exceeds retained history capacity.\n' }];
      record.historyTruncated = true;
    }
    return this.check(await this.run('command_finish', [this.prefix, id, job.token, session.revision, Date.now(),
      state ? JSON.stringify(state) : null, JSON.stringify(record), closed, record.durationMs, c.sessionTTL * 1000,
      c.maxHistory, c.transcriptBytes, c.slotBytes, session.python?.bytes ?? 0, JSON.stringify(initialState())]));
  }
  async remove(id, owner) {
    this.check(await this.run('session_remove', [this.prefix, id, owner, Date.now()]));
  }
}
