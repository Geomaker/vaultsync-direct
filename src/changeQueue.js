import { open } from "./fsEncrypt.js";
var ChangeQueue = class _ChangeQueue {
  constructor(storage) {
    this.storage = storage;
    this.data = { version: 1, generation: 0, items: [] };
    this.tail = Promise.resolve();
  }
  static async open(storage) {
    const queue = new _ChangeQueue(storage);
    const raw = await storage.load();
    if (raw == null) return queue;
    if (typeof raw !== "object") throw new Error("Invalid queue data");
    const data = raw;
    if (data.version !== 1 || !Number.isSafeInteger(data.generation) || data.generation < 0 || !Array.isArray(data.items))
      throw new Error("Invalid queue data");
    const seen = /* @__PURE__ */ new Set();
    for (const item of data.items) {
      if (!item || !validPath(item.path) || !Number.isSafeInteger(item.generation) || item.generation < 1 || item.generation > data.generation || seen.has(item.path))
        throw new Error("Invalid queue item");
      seen.add(item.path);
    }
    queue.data = { ...data, items: data.items.map((item) => ({ ...item })) };
    return queue;
  }
  serialize(operation) {
    const result = this.tail.then(operation);
    this.tail = result.then(() => void 0, () => void 0);
    return result;
  }
  /** Mark paths together, e.g. both old and new paths on rename. */
  mark(...paths) {
    return this.serialize(async () => {
      if (paths.some((path) => !validPath(path))) throw new Error("Invalid queue path");
      if (!paths.length) return;
      const generation = this.data.generation + 1;
      if (!Number.isSafeInteger(generation)) throw new Error("Queue generation exhausted");
      const items = new Map(this.data.items.map((item) => [item.path, item]));
      for (const path of paths) items.set(path, { path, generation });
      await this.commit({ version: 1, generation, items: [...items.values()] });
    });
  }
  /** Read after pending marks have been persisted. */
  snapshot() {
    return this.serialize(async () => this.data.items.map((item) => ({ ...item })));
  }
  /** Acknowledge only the generation actually transferred. */
  acknowledge(item) {
    return this.serialize(async () => {
      const current = this.data.items.find((entry) => entry.path === item.path);
      if (!current || current.generation !== item.generation) return false;
      await this.commit({ ...this.data, items: this.data.items.filter((entry) => entry.path !== item.path) });
      return true;
    });
  }
  /** Remove only matching generations in one durable write. */
  acknowledgeMany(items) {
    return this.serialize(async () => {
      const generations = new Map(items.map((item) => [item.path, item.generation]));
      const remaining = this.data.items.filter((item) => generations.get(item.path) !== item.generation);
      const removed = this.data.items.length - remaining.length;
      if (removed) await this.commit({ ...this.data, items: remaining });
      return removed;
    });
  }
  async commit(next) {
    await this.storage.save({ ...next, items: next.items.map((item) => ({ ...item })) });
    this.data = next;
  }
};
function validPath(path) {
  return typeof path === "string" && path.length > 0 && !path.includes("\\") && !path.split("/").some((part) => !part || part === "." || part === "..");
}

export { ChangeQueue, validPath };
