import { randomUUID } from 'node:crypto';
import { Store, ApiError, initialState } from './store.js';

// Private sessions reuse atomic admission, cancellation, deduplication and budget
// accounting, but live outside the public terminal-session namespace.
export class PythonStore extends Store {
  constructor(parent) {
    super(parent.run, { ...parent.config, prefix: `${parent.prefix}:python`, global: parent.global,
      sessionTTL: 720, maxHistory: 256 });
    this.parent = parent;
  }
  async createRun(parentId, owner, revision, version) {
    const now = Date.now(), c = this.config;
    return this.check(await this.run('run_create', [this.prefix, this.parent.prefix, this.global, parentId, owner,
      version, revision, randomUUID(), now, now + 720000, c.slotBytes, c.storageBytes]));
  }
  async getRun(id, parentId, owner) {
    const result = await super.get(id, owner, false);
    if (result.session.python?.parentId !== parentId) throw new ApiError('not_found', 404);
    return result;
  }
  async endRun(id, parentId, owner) {
    // Reading first records an expired operation before the run is ended.
    await this.getRun(id, parentId, owner);
    return this.check(await this.run('run_end', [this.prefix, id, parentId, owner, Date.now()]));
  }
  async sealRun(id, parentId, owner) {
    // Keep a short outcome receipt for recovery, but discard script state.
    return this.check(await this.run('run_seal', [this.prefix, id, parentId, owner, JSON.stringify(initialState()), Date.now()]));
  }
}
