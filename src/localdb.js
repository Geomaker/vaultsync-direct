import { open } from "./fsEncrypt.js";
var FILES = "files";
var META = "meta";
function completed(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(new Error("Sync database transaction failed."));
    tx.onerror = () => {
    };
  });
}
function requested(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("Sync database read failed."));
  });
}
function copyState(state) {
  if (!state || typeof state !== "object" || Array.isArray(state)) throw new Error("Invalid sync history.");
  return Object.fromEntries(Object.entries(state).map(([path, value]) => {
    if (!path || path.includes("\\") || path.split("/").some((part) => !part || part === "." || part === "..") || !value || typeof value.localRevision !== "string" || typeof value.remoteRevision !== "string")
      throw new Error("Invalid sync history.");
    return [path, { ...value }];
  }));
}
var SyncDatabase = class _SyncDatabase {
  constructor(db) {
    this.db = db;
    this.tail = Promise.resolve();
    this.previous = {};
    this.generation = 0;
  }
  static async open(id, legacyState, legacyQueue, expectExisting, factory = indexedDB) {
    if (!/^vaultsync-[a-f0-9]+$/.test(id)) throw new Error("Invalid sync database identity.");
    const db = await new Promise((resolve, reject) => {
      const request = factory.open("vaultsync-direct-" + id, 1);
      let rejected = false;
      request.onupgradeneeded = () => {
        request.result.createObjectStore(FILES);
        request.result.createObjectStore(META);
      };
      request.onblocked = () => {
        rejected = true;
        reject(new Error("Sync database is blocked."));
      };
      request.onerror = () => reject(new Error("Sync database is unavailable."));
      request.onsuccess = () => {
        if (rejected) request.result.close();
        else resolve(request.result);
      };
    });
    db.onversionchange = () => db.close();
    const database = new _SyncDatabase(db);
    try {
      const read = db.transaction([FILES, META], "readonly");
      const done = completed(read);
      const files = read.objectStore(FILES);
      const meta = read.objectStore(META);
      const [initialized, keys, values, storedQueue, generation, recoveryRequired] = await Promise.all([
        requested(meta.get("initialized")),
        requested(files.getAllKeys()),
        requested(files.getAll()),
        requested(meta.get("queue")),
        requested(meta.get("generation")),
        requested(meta.get("recoveryRequired")),
        done
      ]);
      if (initialized === true) {
        const state2 = Object.fromEntries(keys.map((key, i) => [String(key), values[i]]));
        database.previous = copyState(state2);
        database.generation = typeof generation === "number" ? generation : 0;
        return { database, state: state2, queue: storedQueue, recovered: recoveryRequired === true };
      }
      const state = expectExisting ? {} : copyState(legacyState);
      const queue = expectExisting ? void 0 : legacyQueue;
      const tx = db.transaction([FILES, META], "readwrite");
      const committed = completed(tx);
      const alreadyInitialized = await requested(tx.objectStore(META).get("initialized"));
      if (alreadyInitialized === true) {
        await committed;
        db.close();
        return _SyncDatabase.open(id, legacyState, legacyQueue, expectExisting, factory);
      }
      const target = tx.objectStore(FILES);
      target.clear();
      for (const [path, value] of Object.entries(state)) target.put(value, path);
      const targetMeta = tx.objectStore(META);
      targetMeta.put(true, "initialized");
      targetMeta.put(0, "generation");
      targetMeta.put(expectExisting, "recoveryRequired");
      if (queue) targetMeta.put(queue, "queue");
      await committed;
      database.previous = copyState(state);
      return { database, state, queue, recovered: expectExisting };
    } catch (error) {
      db.close();
      throw error;
    }
  }
  serialize(work) {
    const result = this.tail.then(work);
    this.tail = result.catch(() => void 0);
    return result;
  }
  /** Reject writes from a second window with stale in-memory history. */
  async commit(work) {
    const tx = this.db.transaction([FILES, META], "readwrite");
    const done = completed(tx);
    const meta = tx.objectStore(META);
    try {
      const generation = await requested(meta.get("generation")) ?? 0;
      if (generation !== this.generation) throw new Error("Sync database changed in another window. Reload the plugin.");
      work(tx);
      meta.put(this.generation + 1, "generation");
      await done;
      this.generation++;
    } catch (error) {
      try {
        tx.abort();
      } catch {
      }
      await done.catch(() => void 0);
      throw error;
    }
  }
  saveState(state) {
    const snapshot = copyState(state);
    return this.serialize(async () => {
      await this.commit((tx) => {
        const files = tx.objectStore(FILES);
        for (const path of Object.keys(this.previous)) {
          if (!Object.prototype.hasOwnProperty.call(snapshot, path)) files.delete(path);
        }
        for (const [path, value] of Object.entries(snapshot)) {
          const old = this.previous[path];
          if (!old || old.localRevision !== value.localRevision || old.remoteRevision !== value.remoteRevision || old.hash !== value.hash)
            files.put(value, path);
        }
      });
      this.previous = snapshot;
    });
  }
  saveQueue(queue) {
    const snapshot = { ...queue, items: queue.items.map((item) => ({ ...item })) };
    return this.serialize(async () => {
      await this.commit((tx) => {
        tx.objectStore(META).put(snapshot, "queue");
      });
    });
  }
  loadMeta(key) {
    return requested(this.db.transaction([META], "readonly").objectStore(META).get(key));
  }
  saveMeta(key, value) {
    return this.serialize(() => this.commit((tx) => {
      tx.objectStore(META).put(value, key);
    }));
  }
  acknowledgeRecovery() {
    return this.serialize(() => this.commit((tx) => {
      tx.objectStore(META).put(false, "recoveryRequired");
    }));
  }
  close() {
    this.db.close();
  }
};

export { FILES, META, completed, requested, copyState, SyncDatabase };
