const assert = require("assert"), Module = require("module"), crypto = require("crypto");
const { server } = require("./sim");
const srv = server(); srv.dirs.delete("app:/V");
class TFile {}
const obsidian = { TFile, Modal: class { open() { this.contentEl = { empty() {}, createEl() {} }; queueMicrotask(() => { this.finish?.(true); }); } close() {} }, Setting: class { addButton() { return this; } }, PluginSettingTab: class {}, Platform: { isMobile: false }, Notice: class {}, getLanguage: () => "en",
  Plugin: class { constructor(app) { this.app = app; } },
  requestUrl: async (r) => { const x = await srv.transport(r); return { status: x.status, json: x.json, arrayBuffer: x.body, headers: {} }; } };
const load = Module._load;
Module._load = function(name, ...rest) { return name === "obsidian" ? obsidian : load.call(this, name, ...rest); };
Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });
const Plugin = require("../main.js").default;
function device(name, storage = new Map()) {
  const files = new Map(), folders = new Set(); let clock = 1e12 + Math.floor(Math.random() * 1e6), listings = 0;
  const stat = (p) => files.has(p) ? { type: "file", mtime: files.get(p).m, size: files.get(p).d.length } : folders.has(p) ? { type: "folder" } : null;
  const file = (p) => files.has(p) ? Object.assign(new TFile(), { path: p, stat: stat(p) }) : null;
  const put = (p, d) => files.set(p, { d: Buffer.from(d), m: ++clock });
  const adapter = { stat: async (p) => stat(p), exists: async (p) => !!stat(p), mkdir: async (p) => folders.add(p), readBinary: async (p) => new Uint8Array(files.get(p).d).buffer,
    list: async (f) => { listings++; const pre = f === "/" ? "" : f + "/", direct = (k) => k.startsWith(pre) && !k.slice(pre.length).includes("/"); return { files: [...files.keys()].filter(direct), folders: [...folders].filter(direct) }; } };
  const app = { vault: { adapter, getAbstractFileByPath: file, modifyBinary: async (f, d) => put(f.path, new Uint8Array(d)), createBinary: async (p, d) => put(p, new Uint8Array(d)) },
    fileManager: { trashFile: async (f) => files.delete(f.path) }, loadLocalStorage: (k) => storage.get(k), saveLocalStorage: (k, v) => storage.set(k, v), secretStorage: { getSecret: () => JSON.stringify({ accessToken: "t", expiresAt: 9e15 }) } };
  const p = new Plugin(app), meta = new Map();
  let queue = [], gen = 0;
  p.settings = { syncEnabled: true, folderMode: "app", folder: "V", device: name, journal: true, maxFileMB: 0, include: [], exclude: [], state: {}, initialized: false, connectionId: "c" };
  p.database = { loadMeta: async (k) => structuredClone(meta.get(k)), saveMeta: async (k, v) => meta.set(k, structuredClone(v)), saveState: async () => {} };
  p.queue = { snapshot: async () => [...queue], acknowledgeMany: async (x) => { queue = queue.filter((q) => !x.some((y) => y.path === q.path && y.generation === q.generation)); } };
  p.settings.cloud = "yandex"; p.settings.cloudMode = "parallel"; p.log = { add() {}, save: async () => {} }; p.persist = async () => {}; p.setStatus = (s) => { p.statusKey = s; };
  p.refreshIndicators = () => {};
  const mark = (...paths) => paths.forEach((path) => { queue = queue.filter((q) => q.path !== path).concat({ path, generation: ++gen }); });
  return { p, files, folders, storage, meta, listings: () => listings,
    write(path, text) { const parts = path.split("/"); for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join("/")); put(path, text); mark(path); },
    move(a, b) { this.write(b, ""); files.set(b, files.get(a)); files.delete(a); mark(a, b); },
    remove(a) { files.delete(a); mark(a); },
    text: (path) => files.get(path)?.d.toString(),
    async sync(reason = "poll") { const before = srv.count; await p.synchronize([reason]); assert.strictEqual(p.statusKey, "synced", p.statusKey + " " + JSON.stringify(p.lastErrors)); return srv.count - before; } };
}
const journalFiles = () => [...srv.files.keys()].filter((k) => k.includes(".vaultsync-journal/"));
const uploads = () => srv.log.filter((l) => l.includes("/upload?")).length;
(async () => {
  const a = device("A"), b = device("B");
  for (let i = 0; i < 200; i++) a.write(`n/${i}.md`, "note " + i);
  await a.sync("manual"); await b.sync("manual"); await a.sync(); await b.sync();
  let seen = b.listings();
  assert.strictEqual(await b.sync(), 1, "idle poll"); assert.strictEqual(b.listings(), seen, "idle poll must not walk the vault");
  for (let i = 0; i < 5; i++) { a.write("n/0.md", "v" + i); await a.sync("edit"); }
  assert.strictEqual(journalFiles().length, 1, "one journal file per writing device");
  await b.sync(); assert.strictEqual(b.text("n/0.md"), "v4");
  for (let i = 0; i < 30; i++) a.move(`n/${i + 10}.md`, `moved/${i}.md`);
  srv.log = []; await a.sync("edit");
  assert.strictEqual(srv.log.filter((l) => l.includes("/move?")).length, 30);
  assert.strictEqual(uploads(), 2, "only the journal is uploaded");
  await b.sync("manual"); assert.strictEqual(b.text("moved/0.md"), "note 10"); assert(!b.files.has("n/10.md")); assert.strictEqual(b.files.size, 200);
  // move fallback when the cloud refuses
  srv.noMove = true; a.move("n/100.md", "fallback.md"); await a.sync("edit"); srv.noMove = false;
  await b.sync(); assert.strictEqual(b.text("fallback.md"), "note 100"); assert(!b.files.has("n/100.md"));
  // folder deleted elsewhere while remembered
  srv.dirs.delete("app:/V/moved"); for (const k of [...srv.files.keys()]) if (k.startsWith("app:/V/moved/")) srv.files.delete(k);
  a.write("moved/new.md", "after folder removal"); await a.sync("edit");
  assert(srv.files.has("app:/V/moved/new.md"));
  // copied device id must not share a journal file
  await a.sync("full"); await b.sync("full");
  const clone = device("C", new Map(a.storage)); await clone.sync("manual");
  clone.write("from-clone.md", "c"); await clone.sync("edit");
  a.write("from-a.md", "a"); await a.sync("edit");
  await a.sync(); await b.sync(); await clone.sync(); await a.sync();
  assert.notStrictEqual(a.storage.get("vaultsync-device"), clone.storage.get("vaultsync-device"));
  for (const d of [a, b, clone]) { assert(d.files.has("from-clone.md"), d.p.settings.device); assert(d.files.has("from-a.md")); }
  // a damaged journal file forces reconciliation
  await b.sync(); a.write("damaged.md", "d"); await a.sync("edit");
  for (const k of journalFiles()) if (k.includes(a.storage.get("vaultsync-device"))) srv.files.set(k, Buffer.from("{broken"));
  await b.sync(); assert(b.files.has("damaged.md"));
  srv.throttle = 2; a.write("throttled.md", "t"); await a.sync("edit"); await b.sync(); assert(b.files.has("throttled.md"));
  console.log("plugin checks passed; last run", b.p.lastStats);
})().catch((e) => { console.error(e); process.exit(1); });
