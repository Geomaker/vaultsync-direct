function defaultSchedule(mobile) {
  return {
    profile: "automatic",
    mobile,
    editDelayMs: 1e4,
    pollIntervalMs: (mobile ? 15 : 5) * 6e4,
    fullIntervalMs: 24 * 60 * 6e4
  };
}
function profileSchedule(profile, mobile) {
  const settings = defaultSchedule(mobile);
  settings.profile = profile;
  if (profile === "economy") {
    settings.editDelayMs = 3e4;
    settings.pollIntervalMs = (mobile ? 60 : 30) * 6e4;
  }
  return settings;
}
function canSync(settings, network, manual = false) {
  return network.online && (manual || !network.blocked);
}
function dueReasons(settings, now, lastPoll, lastFull) {
  if (settings.profile === "manual") return [];
  const reasons = [];
  if (lastFull === null || now - lastFull >= Math.max(1e3, settings.fullIntervalMs)) reasons.push("full");
  if (lastPoll === null || now - lastPoll >= Math.max(1e3, settings.pollIntervalMs)) reasons.push("poll");
  return reasons;
}
var SyncScheduler = class {
  constructor(settings, execute) {
    this.settings = settings;
    this.execute = execute;
    this.pending = /* @__PURE__ */ new Set();
    this.editDue = null;
    this.running = false;
    this.idleWaiters = [];
    this.generation = 0;
  }
  configure(settings) {
    this.settings = settings;
    if (settings.profile === "manual") {
      this.editDue = null;
      for (const reason of this.pending) if (reason !== "manual") this.pending.delete(reason);
    }
  }
  /** Discard scheduled work when synchronization is disabled. */
  clear() {
    this.generation++;
    this.pending.clear();
    this.editDue = null;
  }
  waitForIdle() {
    return this.running ? new Promise((resolve) => this.idleWaiters.push(resolve)) : Promise.resolve();
  }
  edited(now) {
    if (this.settings.profile !== "manual") this.editDue = now + Math.max(0, this.settings.editDelayMs);
  }
  /** Do not wait for the edit delay. */
  flush() {
    if (this.editDue !== null) this.editDue = 0;
  }
  request(reason) {
    if (reason === "manual" || this.settings.profile !== "manual") this.pending.add(reason);
  }
  async tick(now, network) {
    if (!this.running && this.settings.profile !== "manual" && this.editDue !== null && now >= this.editDue) {
      this.pending.add("edit");
      this.editDue = null;
    }
    if (this.running || !this.pending.size || !canSync(this.settings, network, this.pending.has("manual"))) return false;
    const reasons = [...this.pending];
    this.pending.clear();
    this.running = true;
    const generation = this.generation;
    try {
      await this.execute(reasons);
      return true;
    } catch (error) {
      if (generation === this.generation) for (const reason of reasons) this.pending.add(reason);
      throw error;
    } finally {
      this.running = false;
      for (const resolve of this.idleWaiters.splice(0)) resolve();
    }
  }
};

export { defaultSchedule, profileSchedule, canSync, dueReasons, SyncScheduler };
