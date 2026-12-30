/* End to end through the real onload(): startup, outside changes, backups, log, both clouds. */
require("fake-indexeddb/auto");
const assert = require("assert"), Module = require("module"), crypto = require("crypto");
globalThis.DOMParser = require("@xmldom/xmldom").DOMParser;
const { server } = require("./sim");
const yandex = server(); yandex.dirs.delete("app:/V");
function davServer(conditional) {
  const files = new Map(), dirs = new Set([""]), s = { files, log: [] };
  const etag = (d) => crypto.createHash("md5").update(d).digest("hex");
  s.handle = async ({ url, method, headers = {}, body }) => {
    s.log.push(method);
    const u = new URL(url), p = decodeURIComponent(u.pathname).replace(/^\/dav\/?/, "").replace(/\/+$/, ""), parent = p.slice(0, Math.max(0, p.lastIndexOf("/")));
    const res = (status, extra = {}) => ({ status, headers: {}, ...extra });
    const cur = files.get(p);
    if (conditional && ["PUT", "DELETE"].includes(method)) {
      if (headers["If-None-Match"] === "*" && cur) return res(412);
      if (headers["If-Match"] && (!cur || headers["If-Match"] !== '"' + etag(cur) + '"')) return res(412);
    }
    if (method === "PUT") { if (!dirs.has(parent)) return res(409); files.set(p, Buffer.from(body)); return res(201, { headers: conditional ? { ETag: '"' + etag(body instanceof ArrayBuffer ? Buffer.from(body) : body) + '"' } : {} }); }
    if (method === "GET") return cur ? res(200, { headers: { ETag: '"' + etag(cur) + '"' }, arrayBuffer: new Uint8Array(cur).buffer }) : res(404);
    if (method === "MKCOL") { if (dirs.has(p)) return res(405); if (!dirs.has(parent)) return res(409); dirs.add(p); return res(201); }
    if (method === "DELETE") return files.delete(p) ? res(204) : res(404);
    if (method === "MOVE") { const to = decodeURIComponent(new URL(headers.Destination).pathname).replace(/^\/dav\//, ""); if (files.has(to)) return res(412); files.set(to, cur); files.delete(p); return res(201); }
    if (!cur && !dirs.has(p)) return res(404);
    const one = (k) => { const d = files.get(k); const href = "/dav/" + k.split("/").map(encodeURIComponent).join("/") + (d ? "" : "/");
      return `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${d ? `<d:resourcetype/><d:getetag>"${etag(d)}"</d:getetag><d:getcontentlength>${d.length}</d:getcontentlength>` : "<d:resourcetype><d:collection/></d:resourcetype>"}</d:prop></d:propstat></d:response>`; };
    let keys = [p];
    if (headers.Depth === "1") keys = keys.concat([...dirs, ...files.keys()].filter((k) => k && k !== p && k.slice(0, Math.max(0, k.lastIndexOf("/"))) === p));
    return res(207, { arrayBuffer: new TextEncoder().encode(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${keys.map(one).join("")}</d:multistatus>`).buffer });
  };
  return s;
}
let dav;
class TFile {}
let vaultSeq = 0;
const noop = () => {};
class Base {
  constructor(app) { this.app = app; this.events = []; }
  async loadData() { return this.app.data; } async saveData(d) { this.app.data = d; }
  register() {} addSettingTab() {} addStatusBarItem() { return { setText: noop }; } addCommand() {} removeCommand() {}
  addRibbonIcon() { return { setAttribute: noop }; } registerEvent() {} registerDomEvent() {} registerObsidianProtocolHandler() {} registerInterval() {}
}
const obsidian = { setIcon: noop, TFile, Plugin: Base, PluginSettingTab: class {}, Platform: { isMobile: false }, Notice: class { constructor(m) { (globalThis.notices || (globalThis.notices = [])).push(String(m)); } hide() {} }, getLanguage: () => "ru",
  Modal: class { open() { this.contentEl = { empty: noop, createEl: noop }; queueMicrotask(() => this.finish?.(true)); } close() {} },
  Setting: class { addButton() { return this; } setName() { return this; } },
  requestUrl: async (r) => {
    if (r.url.startsWith("https://dav.test/")) return dav.handle(r);
    const x = await yandex.transport(r); return { status: x.status, json: x.json, arrayBuffer: x.body, headers: {} };
  } };
const load = Module._load;
Module._load = function(name, ...rest) { return name === "obsidian" ? obsidian : load.call(this, name, ...rest); };
Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });
globalThis.window = { clearInterval: noop, setInterval: () => 0, setTimeout: () => 0, open: noop };
globalThis.document = { visibilityState: "visible" };
const Plugin = require("../main.js").default;
async function device(name, settings = {}) {
  const files = new Map(), dirs = new Set(), handlers = {}, secrets = new Map(), storage = new Map();
  let clock = 1e12 + ++vaultSeq * 1e7, ready;
  const emit = (e, ...a) => handlers[e]?.forEach((f) => f(...a));
  const put = (p, d) => files.set(p, { d: Buffer.from(d), m: ++clock });
  const file = (p) => files.has(p) ? Object.assign(new TFile(), { path: p, stat: { mtime: 0, size: 0 } }) : null;
  const under = (p) => [...files.keys(), ...dirs].some((k) => k.startsWith(p + "/"));
  const adapter = {
    stat: async (p) => files.has(p) ? { type: "file", mtime: files.get(p).m, size: files.get(p).d.length } : dirs.has(p) || under(p) ? { type: "folder" } : null,
    exists: async (p) => files.has(p) || dirs.has(p) || under(p), mkdir: async (p) => dirs.add(p),
    readBinary: async (p) => new Uint8Array(files.get(p).d).buffer, read: async (p) => files.get(p).d.toString(),
    writeBinary: async (p, d) => put(p, new Uint8Array(d)), write: async (p, d) => put(p, d),
    rmdir: async (p) => { for (const k of [...files.keys()]) if (k.startsWith(p + "/")) files.delete(k); for (const k of [...dirs]) if (k === p || k.startsWith(p + "/")) dirs.delete(k); },
    list: async (f) => { const pre = f === "/" ? "" : f + "/"; const all = new Set([...dirs]); for (const k of files.keys()) { const parts = k.split("/"); for (let i = 1; i < parts.length; i++) all.add(parts.slice(0, i).join("/")); }
      const direct = (k) => k.startsWith(pre) && k !== f && !k.slice(pre.length).includes("/"); return { files: [...files.keys()].filter(direct), folders: [...all].filter(direct) }; }
  };
  const app = { data: { secretId: "vaultsync-" + crypto.randomBytes(8).toString("hex"), syncEnabled: true, folder: "V", device: name, connectionId: "c", startDelay: 0, ...settings },
    vault: { adapter, configDir: ".obsidian", on: (e, f) => (handlers[e] || (handlers[e] = [])).push(f), getAbstractFileByPath: file, modifyBinary: async (f, d) => { put(f.path, new Uint8Array(d)); emit("modify", f); }, createBinary: async (p, d) => { put(p, new Uint8Array(d)); emit("create", file(p)); } },
    workspace: { onLayoutReady: (f) => ready = f, on: noop, getActiveFile: () => app.active }, fileManager: { trashFile: async (f) => files.delete(f.path) },
    loadLocalStorage: (k) => storage.get(k), saveLocalStorage: (k, v) => storage.set(k, v),
    secretStorage: { getSecret: (k) => secrets.get(k) || null, setSecret: (k, v) => secrets.set(k, v) } };
  secrets.set(app.data.secretId, JSON.stringify({ accessToken: "SECRET-TOKEN", expiresAt: 9e15 }));
  const p = new Plugin(app);
  await p.onload();
  return { p, app, files, handlers, secrets,
    layout: () => ready(),
    write(path, text) { const exists = files.has(path); put(path, text); emit(exists ? "modify" : "create", file(path)); },
    outside(path, text) { put(path, text); },
    move(a, b) { files.set(b, files.get(a)); files.delete(a); emit("rename", file(b), a); },
    remove(a) { files.delete(a); emit("delete", { path: a }); },
    text: (path) => files.get(path)?.d.toString(),
    backups: () => [...files.keys()].filter((k) => k.startsWith(".obsidian/") && k.endsWith("/data")),
    async sync(reason = "manual") { await p.markTail; await p.synchronize([reason]); assert.strictEqual(p.statusKey, "synced", name + " " + p.statusKey + " " + JSON.stringify(p.lastErrors)); return p.lastStats.requests; } };
}
async function common(a, b) {
  for (let i = 0; i < 40; i++) a.write(`папка с пробелом/${i}.md`, "note " + i);
  await a.sync(); await b.sync(); await a.sync("poll"); await b.sync("poll");
  const idle = await b.sync("poll");
  a.write("папка с пробелом/0.md", "edited"); const edit = await a.sync("edit");
  const down = await b.sync("poll"); assert.strictEqual(b.text("папка с пробелом/0.md"), "edited");
  a.move("папка с пробелом/1.md", "renamed.md"); await a.sync("edit"); await b.sync("poll");
  assert.strictEqual(b.text("renamed.md"), "note 1"); assert(!b.files.has("папка с пробелом/1.md"));
  a.remove("папка с пробелом/2.md"); await a.sync("edit"); await b.sync("poll"); assert(!b.files.has("папка с пробелом/2.md"));
  return { idle, edit, down };
}

(async () => {
  let n = 0;
  async function run(label, prepare, raceTick) {
    const opt = { folder: "st" + ++n };
    const a = await device("A", opt), b = await device("B", opt); a.layout(); b.layout();
    a.write("x.md", "1"); await a.sync(); await b.sync();
    b.p.holdUntil = 0; b.p.scheduler.editDue = null; await b.p.markTail; await b.sync("poll");
    b.p.scheduler.editDue = null; b.p.scheduler.pending.clear();
    await prepare(a, b);
    const runs = []; const real = b.p.synchronize.bind(b.p);
    b.p.scheduler.execute = async (r) => { await real(r); runs.push(r.join("+")); };
    b.p.settings.lastPoll = 0;
    b.p.holdUntil = Infinity; const started = b.p.start();
    if (raceTick) await b.p.tick();
    await started;
    for (let i = 0; i < 4; i++) { await b.p.markTail; if (b.p.scheduler.editDue !== null) b.p.scheduler.editDue = 0; await b.p.tick(); }
    console.log(label, JSON.stringify(runs)); assert.strictEqual(runs.length, 1, label);
  }
  await run("nothing changed       ", async () => {});
  await run("new file in cloud     ", async (a) => { a.write("y.md", "2"); await a.sync("edit"); });
  await run("unsent local edit     ", async (a, b) => { b.write("x.md", "local"); await b.p.markTail; b.p.scheduler.editDue = null; });
  await run("edited outside        ", async (a, b) => { b.outside("x.md", "outside!"); });
  await run("timer during start-up ", async () => {}, true);
  // a real edit right after a download is still noticed
  const d = await device("D", { folder: "own" }), e = await device("E", { folder: "own" }); d.layout(); e.layout();
  d.write("z.md", "1"); await d.sync(); await e.sync(); await e.p.markTail; assert.strictEqual(e.p.pendingCount, 0, "downloads are not edits");
  e.write("z.md", "mine"); await e.p.markTail; assert.strictEqual(e.p.pendingCount, 1);
  e.remove("z.md"); await e.p.markTail; assert.strictEqual(e.p.pendingCount, 1); await e.sync("edit"); await d.sync("poll"); await d.p.markTail; assert(!d.files.has("z.md")); assert.strictEqual(d.p.pendingCount, 0, "own deletions are not edits");
  console.log("own-write checks passed");
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
