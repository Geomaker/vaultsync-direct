/* Safety copies of local files made before they are replaced or deleted. Never synchronized. */
class Backups {
  constructor(adapter, dir, options) {
    this.adapter = adapter;
    this.dir = dir;
    this.options = options;
    this.tail = Promise.resolve();
  }
  serial(task) {
    const result = this.tail.then(task);
    this.tail = result.catch(() => void 0);
    return result;
  }
  async ensure(folder) {
    const parts = folder.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const path = parts.slice(0, i).join("/");
      if (!await this.adapter.exists(path)) await this.adapter.mkdir(path);
    }
  }
  /** Throws if the copy cannot be stored, so the caller keeps the original. */
  save(path, force = false) {
    const { enabled } = this.options();
    if (!enabled && !force) return Promise.resolve();
    return this.serial(async () => {
      try {
        if (await this.adapter.exists(path)) await this.put(path, await this.adapter.readBinary(path));
      } catch {
        throw new Error("Backup failed; file preserved.");
      }
    });
  }
  /** A version that is not on disk, e.g. the cloud side of a conflict. */
  saveData(path, data) {
    return this.serial(async () => {
      try {
        await this.put(path, new Uint8Array(data).slice().buffer);
      } catch {
        throw new Error("Backup failed; file preserved.");
      }
    });
  }
  async put(path, data) {
    const { days, maxMB } = this.options();
    if (data.byteLength > maxMB * 1024 * 1024) throw new Error("too large");
    const id = String(Date.now()).padStart(15, "0") + "-" + Math.random().toString(16).slice(2, 8);
    const folder = this.dir + "/" + id;
    await this.ensure(folder);
    await this.adapter.writeBinary(folder + "/data", data);
    await this.adapter.write(folder + "/meta.json", JSON.stringify({ path, size: data.byteLength }));
    await this.prune(days, maxMB, id);
  }
  async list() {
    if (!await this.adapter.exists(this.dir)) return [];
    const entries = [];
    for (const folder of (await this.adapter.list(this.dir)).folders) {
      const id = folder.slice(folder.lastIndexOf("/") + 1);
      try {
        const meta = JSON.parse(await this.adapter.read(folder + "/meta.json"));
        entries.push({ id, path: meta.path, size: meta.size, time: Number(id.split("-")[0]) });
      } catch {
        entries.push({ id, path: null, size: 0, time: Number(id.split("-")[0]) });
      }
    }
    return entries.sort((a, b) => b.id.localeCompare(a.id));
  }
  remove(id) {
    return this.adapter.rmdir(this.dir + "/" + id, true);
  }
  async prune(days, maxMB, keep) {
    let total = 0;
    for (const entry of await this.list()) {
      total += entry.size;
      if (entry.id !== keep && (entry.time < Date.now() - days * 864e5 || total > maxMB * 1024 * 1024)) {
        total -= entry.size;
        await this.remove(entry.id);
      }
    }
  }
  clear() {
    return this.serial(async () => {
      if (await this.adapter.exists(this.dir)) await this.adapter.rmdir(this.dir, true);
    });
  }
  read(id) {
    return this.adapter.readBinary(this.dir + "/" + id + "/data");
  }
}
export { Backups };
