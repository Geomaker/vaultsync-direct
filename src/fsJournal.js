import { mapLimit } from "./pool.js";
/*
 * Cloud change journal, one file per device. A device rewrites only its own file,
 * so devices cannot overwrite each other. Batches only name changed paths; the
 * truth is read back from metadata. Any doubt leads to a full reconciliation.
 */
const JOURNAL_DIR = ".vaultsync-journal";
const DAY = 864e5;
const MAX_ENTRY_PATHS = 200;
const MAX_BATCHES = 200;
const DEVICE_FILE = /^dev-([0-9a-f]+)\.json$/;
const LEGACY_FILE = /^\d{15}-[0-9a-f]+\.json$/;
const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (data) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), (b) => b.toString(16).padStart(2, "0")).join("");
const parse = (bytes) => JSON.parse(new TextDecoder().decode(bytes));
function validDevice(d) {
  return d?.v === 2 && Number.isSafeInteger(d.seq) && Number.isSafeInteger(d.dropped) && Array.isArray(d.batches) && d.batches.every((b) => Number.isSafeInteger(b.seq) && (b.full || Array.isArray(b.paths)));
}
class JournalStore {
  /** options: key, cache, full, deviceId, own, saveOwn(own), newDeviceId(id) */
  constructor(base, options) {
    this.base = base;
    this.options = options;
    this.capabilities = base.capabilities;
    this.cache = options.cache && options.cache.key === options.key ? options.cache : null;
    this.deviceId = options.deviceId || randomId();
    this.own = options.own?.id === this.deviceId ? options.own : null;
    this.dirty = false;
    this.changed = false;
    this.tail = Promise.resolve();
    /* path -> [version, edit time] of what this device wrote. */
    this.written = /* @__PURE__ */ new Map();
  }
  file(name) {
    return JOURNAL_DIR + "/" + name;
  }
  get ownName() {
    return "dev-" + this.deviceId + ".json";
  }
  /** Never overwrite a file that is not provably ours (copied vault, lost state): take a new id. */
  claim(current) {
    this.verified = true;
    const ours = !current || this.own && (current.revision === this.own.rev || current.revision === this.own.pendingRev);
    if (ours) return false;
    this.deviceId = randomId();
    this.own = null;
    this.options.newDeviceId?.(this.deviceId);
    return true;
  }
  /** Bring the cached remote index up to date. Runs once per synchronization. */
  refresh() {
    return this.refreshing || (this.refreshing = this.update().catch((error) => {
      this.refreshing = null;
      throw error;
    }));
  }
  async update() {
    const items = (await this.base.listFolder(JOURNAL_DIR, true)).filter((i) => i.type === "file");
    const old = this.cache;
    let walk = false;
    /* The first cause found is the one reported in the log. */
    const need = (reason) => {
      if (!walk) this.walkReason = reason;
      walk = true;
    };
    if (this.options.full) need(this.options.fullReason || "button");
    else if (!old) need(this.options.noCacheReason || "noCache");
    else if (Date.now() - old.checkedAt > 14 * DAY) need("stale");
    if (this.claim(items.find((i) => i.name === this.ownName))) need("newId");
    const seen = { devices: {}, legacy: [] };
    const changed = /* @__PURE__ */ new Set();
    const times = {};
    const stale = [];
    await mapLimit(items.filter((i) => DEVICE_FILE.test(i.name) && i.name !== this.ownName), 6, async (item) => {
      const prev = old?.seen?.devices?.[item.name];
      if (!walk && prev?.rev === item.revision) {
        seen.devices[item.name] = prev;
        return;
      }
      const bytes = await this.base.download(this.file(item.name));
      let data;
      try {
        data = parse(bytes);
      } catch {
      }
      if (!validDevice(data)) {
        need("corrupt");
        seen.devices[item.name] = { rev: item.revision, seq: 0 };
        return;
      }
      const from = prev?.seq ?? 0;
      if (data.dropped > from) need("remoteLarge");
      for (const batch of data.batches) {
        for (const [path, value] of Object.entries(batch.times || {})) if (Array.isArray(value) && Number.isFinite(value[1])) times[path] = value;
        if (batch.seq <= from) continue;
        if (batch.full) need("remoteLarge");
        else batch.paths.forEach((p) => changed.add(p));
      }
      seen.devices[item.name] = { rev: item.revision, seq: data.seq };
      if (data.seq < Date.now() - 30 * DAY) stale.push(item.name);
    });
    const known = new Set(old?.seen?.legacy);
    const legacy = items.filter((i) => LEGACY_FILE.test(i.name));
    seen.legacy = legacy.map((i) => i.name);
    await mapLimit(legacy.filter((i) => !walk && !known.has(i.name)), 6, async (item) => {
      const entry = parse(await this.base.download(this.file(item.name)));
      if (entry.v !== 1 || entry.full || !Array.isArray(entry.paths)) need("remoteLarge");
      else entry.paths.forEach((p) => changed.add(p));
    });
    if (walk) {
      const entries = await this.base.list();
      this.cache = { key: this.options.key, files: Object.fromEntries(entries.map((e) => [e.path, [e.revision, e.size]])) };
      const expired = [...stale, ...seen.legacy.filter((n) => Number(n.split("-")[0]) < Date.now() - 30 * DAY)].slice(0, 50);
      await mapLimit(expired, 4, (n) => this.base.remove(this.file(n)).catch(() => void 0));
    } else await mapLimit([...changed], 8, (path) => this.stat(path));
    this.cache.times = { ...old?.times, ...this.cache.times, ...times };
    if (Object.keys(times).length) this.dirty = true;
    this.changed = walk || changed.size > 0;
    if (this.changed || JSON.stringify(seen) !== JSON.stringify(old?.seen) || Date.now() - old.checkedAt > DAY) {
      this.dirty = true;
      this.cache.checkedAt = Date.now();
    }
    this.cache.seen = seen;
    this.walked = walk;
  }
  /** Planning view without a request; writes are still guarded against the live file. */
  cached(path) {
    const hit = this.cache?.files[path];
    return hit ? { path, revision: hit[0], size: hit[1] } : null;
  }
  async list() {
    await this.refresh();
    return Object.entries(this.cache.files).map(([path, [revision, size]]) => ({ path, revision, size }));
  }
  remember(path, entry) {
    if (!this.cache) return;
    const had = this.cache.files[path];
    if (entry) {
      if (had && had[0] === entry.revision && had[1] === entry.size) return;
      this.cache.files[path] = [entry.revision, entry.size];
    } else {
      if (!had) return;
      delete this.cache.files[path];
    }
    this.dirty = true;
  }
  /** Append a batch to this device's file. State is saved before the upload, so nothing is lost. */
  announce(paths) {
    const result = this.tail.then(async () => {
      if (!this.verified) this.claim(await this.base.stat(this.file(this.ownName)));
      this.own || (this.own = { id: this.deviceId, seq: 0, dropped: 0, batches: [] });
      const own = this.own;
      own.seq = Math.max(Date.now(), own.seq + 1);
      const times = Object.fromEntries(paths.filter((p) => this.written.has(p)).map((p) => [p, this.written.get(p)]));
      own.batches.push(paths.length > MAX_ENTRY_PATHS ? { seq: own.seq, full: true } : { seq: own.seq, paths, ...Object.keys(times).length && { times } });
      while (own.batches.length > MAX_BATCHES) own.dropped = own.batches.shift().seq;
      const bytes = new TextEncoder().encode(JSON.stringify({ v: 2, seq: own.seq, dropped: own.dropped, batches: own.batches }));
      own.pendingRev = await sha256(bytes);
      await this.options.saveOwn?.(own);
      own.rev = await this.base.put(this.file(this.ownName), bytes) || own.pendingRev;
      await this.options.saveOwn?.(own);
    });
    this.tail = result.catch(() => void 0);
    return result;
  }
  async stat(path) {
    const entry = await this.base.stat(path);
    this.remember(path, entry);
    return entry;
  }
  read(path, expected) {
    return this.base.read(path, expected);
  }
  /** Edit time from the journal, trusted only for exactly the version it was written for. */
  async editTime(path) {
    await this.refresh();
    const known = this.cache?.times?.[path], current = this.cache?.files[path];
    if (known && current && known[0] === current[0]) return { time: known[1], reliable: true };
    const own = await this.base.editTime?.(path);
    return own ? { time: own.time, reliable: false } : null;
  }
  async write(path, data, expected, meta) {
    const entry = await this.base.write(path, data, expected);
    this.remember(path, { revision: entry.revision, size: data.length });
    if (meta?.mtime) {
      this.written.set(path, [entry.revision, meta.mtime]);
      if (this.cache) (this.cache.times || (this.cache.times = {}))[path] = [entry.revision, meta.mtime];
    }
    return { ...entry, size: data.length };
  }
  async moveFolder(from, to) {
    await this.base.moveFolder(from, to);
    for (const [path, [revision, size]] of Object.entries(this.cache?.files || {})) {
      if (!path.startsWith(from + "/")) continue;
      this.remember(path, null);
      this.remember(to + path.slice(from.length), { revision, size });
    }
  }
  async trashFolder(path) {
    await this.base.trashFolder(path);
    for (const file of Object.keys(this.cache?.files || {})) if (file.startsWith(path + "/")) this.remember(file, null);
  }
  hasFolder(path) {
    return this.base.hasFolder(path);
  }
  listTree(folder) {
    return this.base.listTree(folder);
  }
  async move(from, to, expected) {
    const entry = await this.base.move(from, to, expected);
    const moved = this.cache?.times?.[from];
    if (moved && moved[0] === expected) this.written.set(to, this.cache.times[to] = [entry.revision, moved[1]]);
    this.remember(from, null);
    this.remember(to, entry);
    return entry;
  }
  async trash(path, expected) {
    await this.base.trash(path, expected);
    this.remember(path, null);
  }
}
export { JOURNAL_DIR, JournalStore };
