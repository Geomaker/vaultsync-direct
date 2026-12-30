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
  const a = await device("A", { folder: "long", cloudMode: "turns" }); a.layout(); a.write("x.md", "1"); await a.sync();
  const runs = []; const real = a.p.synchronize.bind(a.p);
  const good = obsidian.requestUrl; obsidian.requestUrl = async (r) => { await new Promise((s) => setTimeout(s, 40)); return good(r); };
  a.p.scheduler.execute = async (r) => { runs.push(r.join("+")); await real(r); };
  a.p.holdUntil = 0; a.p.settings.lastFull = null; a.p.scheduler.editDue = null; a.p.lastRunEnd = 0;
  const first = a.p.resume();
  await new Promise((s) => setTimeout(s, 60)); await a.p.tick();   // the one-second timer fires during a long run
  await first; await a.p.tick();
  console.log("long daily check with a timer tick in the middle:", JSON.stringify(runs)); assert.deepStrictEqual(runs, ["poll+full"]);
  // typing while a note is being sent: no back-to-back runs, and not the same note again for 30 s
  const note = async (text) => { a.write("x.md", text); await a.p.markTail; };
  const realNow = Date.now; let ahead = 0; Date.now = () => realNow() + ahead;
  a.p.settings.editInterval = 30; runs.length = 0; a.p.lastSent = new Map(); await note("2"); ahead += 11e3;
  const sending = a.p.tick(); await new Promise((s) => setTimeout(s, 60)); await note("3"); ahead += 11e3; await a.p.tick(); await sending;
  assert.deepStrictEqual(runs, ["edit"], "nothing queued during the run");
  await a.p.tick(); assert.strictEqual(runs.length, 1, "held: sent a moment ago"); assert(a.p.scheduler.editDue > Date.now()); assert.strictEqual(a.p.pendingCount, 1);
  ahead += 31e3; await a.p.tick(); assert.strictEqual(runs.length, 2); assert.strictEqual(a.p.pendingCount, 0);
  // another note is not held back; flush and manual runs ignore the limit
  runs.length = 0; await note("4"); a.write("other.md", "o"); await a.p.markTail; ahead += 11e3; await a.p.tick(); assert.strictEqual(runs.length, 1); assert.strictEqual(a.p.pendingCount, 1, "only the recent note waits");
  await a.p.flush(); assert.strictEqual(a.p.pendingCount, 0, "flush sends at once");
  const log = a.p.log.text("ru"); assert(/после правки\): отправка изменений, через \d+ с после последнего сохранения/.test(log), log.slice(-600));
  assert.strictEqual(a.p.settings.schedule.editDelayMs, 10000);
  console.log("repeat and typing checks passed");
  assert(/Отложено на \d+ с: заметка недавно отправлялась/.test(a.p.log.text("ru")));
  // every full check says why
  const why = () => { const e = a.p.log.entries.filter((x) => x.code === "walk").at(-1); return e?.reason; };
  const run = async (reason) => { const n = a.p.log.entries.length; await a.sync(reason); return why(); };
  a.p.forceFull = true; a.p.forceReason = "mode"; assert.strictEqual(await run("poll"), "mode");
  assert(a.p.log.text("ru").includes("Полная сверка облака: сменён режим работы"));
  await a.p.database.saveMeta("remoteIndex", null); assert.strictEqual(await run("poll"), "noCache");
  await a.p.database.saveMeta("remoteIndex", null); a.p.settings.walkNext = "error"; assert.strictEqual(await run("poll"), "error"); assert(!a.p.settings.walkNext);
  a.p.dailyDue = true; assert.strictEqual(await run("full"), "daily");
  const b = await device("B", { folder: "long" }); b.layout(); await b.sync(); for (let i = 0; i < 205; i++) b.write("many/" + i + ".md", "m" + i); await b.p.markTail; await b.sync("edit");
  assert.strictEqual(await run("poll"), "remoteLarge");
  // the old default of 30 seconds is switched off once, other values stay
  const old = await device("OLD", { folder: "o", editInterval: 30 }), own = await device("OWN", { folder: "o", editInterval: 45 });
  assert.strictEqual(old.p.settings.editInterval, 0); assert.strictEqual(own.p.settings.editInterval, 45);
  console.log("walk reason and limit checks passed");
  process.exit(0);
})();
