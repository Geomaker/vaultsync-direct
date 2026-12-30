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
    if (method === "PUT") { if (!dirs.has(parent)) return res(409); files.set(p, Buffer.from(body)); (s.times || (s.times = new Map())).set(p, s.dated && headers["X-OC-Mtime"] ? Number(headers["X-OC-Mtime"]) * 1000 : Date.now()); return res(201, { headers: conditional ? { ETag: '"' + etag(body instanceof ArrayBuffer ? Buffer.from(body) : body) + '"' } : {} }); }
    if (method === "GET") return cur ? res(200, { headers: { ETag: '"' + etag(cur) + '"' }, arrayBuffer: new Uint8Array(cur).buffer }) : res(404);
    if (method === "MKCOL") { if (dirs.has(p)) return res(405); if (!dirs.has(parent)) return res(409); dirs.add(p); return res(201); }
    if (method === "DELETE") return files.delete(p) ? res(204) : res(404);
    if (method === "MOVE") { const to = decodeURIComponent(new URL(headers.Destination).pathname).replace(/^\/dav\//, ""); if (files.has(to)) return res(412); files.set(to, cur); files.delete(p); return res(201); }
    if (!cur && !dirs.has(p)) return res(404);
    const one = (k) => { const d = files.get(k); const href = "/dav/" + k.split("/").map(encodeURIComponent).join("/") + (d ? "" : "/");
      return `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${d ? `<d:resourcetype/><d:getetag>"${etag(d)}"</d:getetag><d:getcontentlength>${d.length}</d:getcontentlength><d:getlastmodified>${new Date(s.times?.get(k) || 0).toUTCString()}</d:getlastmodified>` : "<d:resourcetype><d:collection/></d:resourcetype>"}</d:prop></d:propstat></d:response>`; };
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
  Modal: class { open() { const node = { empty: noop, createEl: () => ({ addEventListener: noop }), createDiv: () => node }; this.contentEl = node; queueMicrotask(() => this.finish?.(true)); } close() {} },
  Setting: class { addButton() { return this; } setName() { return this; } setClass() { return this; } },
  requestUrl: async (r) => {
    if (r.url.startsWith("https://dav.test/")) return dav.handle(r);
    if (r.method === "PATCH") { const key = new URL(r.url).searchParams.get("path"); (yandex.props || (yandex.props = new Map())).set(key, JSON.parse(r.body).custom_properties); return { status: 200, json: {}, headers: {} }; }
    const u = new URL(r.url);
    if ((u.searchParams.get("fields") || "").includes("custom_properties")) { const key = u.searchParams.get("path"), data = yandex.files.get(key); return { status: 200, headers: {}, json: { type: "file", sha256: crypto.createHash("sha256").update(data).digest("hex"), modified: new Date().toISOString(), custom_properties: yandex.props?.get(key) } }; }
    const x = await yandex.transport(r); return { status: x.status, json: x.json, arrayBuffer: x.body, headers: {} };
  } };
const load = Module._load;
Module._load = function(name, ...rest) { return name === "obsidian" ? obsidian : load.call(this, name, ...rest); };
Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });
globalThis.window = { clearTimeout: noop, clearInterval: noop, setInterval: () => 0, setTimeout: () => 0, open: noop };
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
  if (p.settingsTab) p.settingsTab.display = () => {};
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
  const a = await device("A"), b = await device("B");
  // handlers exist only after layout, so loading a vault marks nothing
  assert.strictEqual(a.handlers.create, undefined); a.layout(); b.layout(); assert(a.handlers.create);
  console.log("yandex", await common(a, b));
  assert.strictEqual(b.backups().length, 0, "backups are off by default");
  // outside changes are found by the local scan, without cloud requests
  const before = yandex.count;
  for (let i = 3; i < 6; i++) a.outside(`папка с пробелом/${i}.md`, "external " + i);
  await a.p.scanExternal(); if (a.p.pendingCount !== 3) console.log(a.p.log.text("en").split("\n").slice(-8), a.p.settings.initialized, Object.keys(a.p.settings.state).length, a.p.queue.data, a.p.queue.snapshot.toString()); assert.strictEqual(a.p.pendingCount, 3); assert.strictEqual(yandex.count, before);
  b.p.settings.backups = true;
  const n = await a.sync("edit"); console.log("3 outside edits, requests:", n);
  await b.sync("poll");
  assert.strictEqual(b.text("папка с пробелом/3.md"), "external 3"); assert.strictEqual(b.backups().length, 3);
  const copy = (await b.p.backups.list()).find((e) => e.path.endsWith("/3.md"));
  await b.p.restoreBackup(copy); assert.strictEqual(b.text("папка с пробелом/3.md"), "note 3");
  // a copy that cannot be stored leaves the file untouched
  await b.sync("edit"); b.p.settings.backupMB = 0.000001;
  a.write("папка с пробелом/4.md", "newer than b"); await a.sync("edit");
  await b.p.synchronize(["poll"]); assert.strictEqual(b.text("папка с пробелом/4.md"), "external 4"); assert.strictEqual(b.p.lastErrors[0].message, "Backup failed; file preserved.");
  b.p.settings.backupMB = 200; await b.sync(); assert.strictEqual(b.text("папка с пробелом/4.md"), "newer than b");
  // stale cache: never overwrite, reconcile and keep both
  a.write("папка с пробелом/7.md", "from A"); await a.sync("edit");
  b.write("папка с пробелом/7.md", "from B"); await b.p.markTail; await b.p.synchronize(["edit"]); assert.strictEqual(b.p.statusKey, "pendingErrors");
  await b.sync(); assert([...b.files].some(([k, v]) => k.includes("conflict") && v.d.toString() === "from A"));
  // many files: uploads of a folder are verified by one listing
  for (let i = 10; i < 34; i++) a.write(`папка с пробелом/${i}.md`, "bulk " + i);
  const bulk = await a.sync("edit"); console.log("24 edits, requests:", bulk, "per file:", (bulk / 24).toFixed(1)); assert(bulk < 24 * 4);
  // log: translated, persisted, no secrets, names can be hidden
  const text = a.p.log.text("ru");
  assert(text.includes("Начало синхронизации") && !text.includes("SECRET-TOKEN") && text.includes("renamed.md"));
  assert(b.p.log.text("ru").includes("Не удалось сохранить защитную копию"));
  a.p.settings.logHideNames = true; a.write("private.md", "x"); await a.sync("edit"); assert(!a.p.log.text("en").includes("private.md"));
  assert((await a.p.database.loadMeta("log")).length <= 500);
  // start-up: queue goes first
  a.write("queued.md", "q"); await a.p.markTail; a.p.queueFirst = false; await a.p.start(); assert(yandex.files.has("app:/V/queued.md"));
  // flush on hide
  a.write("hidden.md", "h"); a.p.settings.flushOnHide = true; await a.p.flush(); assert(yandex.files.has("app:/V/hidden.md"));
  // WebDAV, with and without conditional requests
  for (const conditional of [true, false]) {
    dav = davServer(conditional);
    const w = { cloud: "webdav", webdav: { url: "https://dav.test/dav", username: "u", folder: "V", probe: null } };
    const c = await device("C", structuredClone(w)), d = await device("D", structuredClone(w));
    for (const x of [c, d]) { await x.p.connectWebdav("pass"); assert(x.p.settings.webdav.probe, "probe"); assert.strictEqual(x.p.settings.webdav.probe.conditional, conditional); x.layout(); }
    console.log("webdav conditional=" + conditional, await common(c, d));
    dav.log = []; c.write("папка с пробелом/3.md", "count me"); await c.sync("edit"); console.log("  one edit:", dav.log.join(" "));
    d.write("папка с пробелом/3.md", "conflicting"); await d.p.markTail; await d.p.synchronize(["edit"]); await d.sync();
    assert([...d.files.keys()].some((k) => k.includes("conflict")));
    assert(!c.p.log.text("en").includes("pass "));
  }
  // ---- 0.7.2 ----
  const log = () => { const l = yandex.log.map((x) => x.replace(/https:\/\/cloud-api\.yandex\.net\/v1\/disk\/resources/, "").split("?")[0] + ""); return l; };
  const seenCalls = (part) => yandex.log.filter((l) => l.includes(part)).length;
  yandex.files.clear(); yandex.dirs.clear(); for (const d of ["disk:/", "app:"]) yandex.dirs.add(d);
  const reqs = {};
  for (const mode of ["parallel", "turns", "single"]) {
    const x = await device("X-" + mode, { cloudMode: mode, folder: mode }), y = await device("Y-" + mode, { cloudMode: mode, folder: mode });
    x.layout(); y.layout();
    for (let i = 0; i < 12; i++) x.write(`f/${i}.md`, "n" + i);
    await x.sync(); await y.sync(); await x.sync("poll"); await y.sync("poll");
    x.write("f/0.md", "edited"); yandex.log = []; reqs[mode] = await x.sync("edit");
    if (mode !== "single") { await y.sync("poll"); assert.strictEqual(y.text("f/0.md"), "edited"); }
    if (mode === "turns") {
      // the other device changed something: full sync before sending, nothing is lost
      y.write("f/1.md", "from y"); await y.sync("edit");
      x.write("f/2.md", "from x"); await x.sync("edit");
      assert.strictEqual(x.text("f/1.md"), "from y");
      x.write("f/1.md", "x again"); await x.sync("edit"); await y.sync("poll"); assert.strictEqual(y.text("f/1.md"), "x again"); assert.strictEqual(y.text("f/2.md"), "from x");
      x.p.settings.schedule.pollIntervalMs = 1; x.p.settings.lastPoll = 0; x.p.settings.lastFull = Date.now(); x.p.holdUntil = 0; yandex.log = []; await x.p.tick(); if (yandex.log.length) console.log(yandex.log, x.p.log.text("en").split("\n").slice(-6), x.p.pendingCount); assert.strictEqual(yandex.log.length, 0, "no polling");
    }
    if (mode === "single") { y.write("unused.md", "u"); x.write("f/3.md", "three"); await x.sync("edit"); x.p.settings.lastPoll = 0; x.p.holdUntil = 0; yandex.log = []; await x.p.tick(); assert.strictEqual(yandex.log.length, 0); assert.strictEqual(yandex.files.get("app:/single/f/3.md").toString(), "three"); }
  }
  console.log("one changed file, requests:", reqs);
  assert(reqs.single === 3 && reqs.turns < reqs.parallel);
  // touched but identical files are not uploaded
  const h = await device("H", { folder: "h" }); h.layout();
  h.write("same.md", "text"); await h.sync(); h.write("same.md", "text"); yandex.log = []; await h.sync("edit");
  assert.strictEqual(seenCalls("/upload?"), 0); assert.strictEqual(yandex.log.length, 0);
  // full check at start-up
  yandex.files.set("app:/h/web.md", Buffer.from("from web"));
  h.p.settings.fullOnStart = true; await h.p.start(); assert.strictEqual(h.text("web.md"), "from web");
  // folder commands
  for (let i = 0; i < 6; i++) h.write(`old/s/${i}.md`, "v" + i); await h.sync("edit");
  const h2 = await device("H2", { folder: "h" }); h2.layout(); await h2.sync();
  for (let i = 0; i < 6; i++) h.move(`old/s/${i}.md`, `renamed/s/${i}.md`);
  yandex.log = []; await h.sync("edit"); assert.strictEqual(seenCalls("/move?"), 1, "one folder move"); assert(seenCalls("/operations") >= 1);
  await h2.sync("poll"); assert.strictEqual(h2.text("renamed/s/5.md"), "v5"); assert(!h2.files.has("old/s/5.md"));
  // a new cloud file in the folder forces per-file handling and survives
  yandex.files.set("app:/h/renamed/s/foreign.md", Buffer.from("keep me"));
  for (let i = 0; i < 6; i++) h.remove(`renamed/s/${i}.md`);
  h.p.settings.cloudCopies = false; yandex.log = []; await h.sync("edit"); assert(yandex.files.has("app:/h/renamed/s/foreign.md"));
  await h.sync("full"); assert.strictEqual(h.text("renamed/s/foreign.md"), "keep me");
  for (let i = 0; i < 6; i++) h.write(`bin/${i}.md`, "b" + i); await h.sync("edit");
  for (let i = 0; i < 6; i++) h.remove(`bin/${i}.md`);
  yandex.log = []; await h.sync("edit"); assert.strictEqual(seenCalls("DELETE "), 1, "one folder delete"); assert(![...yandex.files.keys()].some((k) => k.startsWith("app:/h/bin/")));
  // cloud copies and restore from the command
  h.p.settings.cloudCopies = true;
  h.write("note.md", "version 1"); await h.sync("edit"); h.write("note.md", "version 2"); await h.sync("edit");
  let versions = await h.p.cloudVersions("note.md"); assert.strictEqual(versions.length, 1); assert.strictEqual(versions[0].device, "H");
  yandex.noCopy = true; h.write("note.md", "version 3"); await h.p.markTail; await h.p.synchronize(["edit"]); yandex.noCopy = false;
  assert.strictEqual(yandex.files.get("app:/h/note.md").toString(), "version 2", "no copy, no overwrite");
  await h.sync(); h.p.settings.backups = false;
  const kept2 = h.backups().length; assert(await h.p.restoreVersion(versions[0])); assert.strictEqual(h.text("note.md"), "version 1");
  assert.strictEqual(h.backups().length, kept2 + 1, "current text kept although copies are off");
  await h.sync("edit"); assert.strictEqual(yandex.files.get("app:/h/note.md").toString(), "version 1");
  await h.sync("full"); assert(!h.files.has(".vaultsync-versions/note.md"));
  assert((await h.p.cloudVersions()).length >= 1);
  // encrypted: hash skip, copies and restore
  const e = await device("E", { folder: "e", encrypted: true, cloudCopies: true }); e.layout();
  const crypt = await require("./bundle.js").createEncryption("correct horse battery");
  yandex.dirs.add("app:/e"); yandex.dirs.add("app:/e/files"); e.p.unlocked = await crypt.openStore(null);
  e.write("secret.md", "one"); await e.sync(); e.write("secret.md", "one"); yandex.log = []; await e.sync("edit"); assert.strictEqual(yandex.log.length, 0, "encrypted hash skip");
  e.write("secret.md", "two"); await e.sync("edit");
  const all = await e.p.cloudVersions(); assert.strictEqual(all[0].path, "secret.md");
  assert(await e.p.restoreVersion((await e.p.cloudVersions("secret.md"))[0])); assert.strictEqual(e.text("secret.md"), "one");
  // leaving single-device mode tells the others to reconcile
  const s1 = await device("S1", { cloudMode: "single", folder: "s" }), s2 = await device("S2", { folder: "s" }); s1.layout(); s2.layout();
  s1.write("a.md", "1"); await s1.sync(); await s2.sync(); s1.write("late.md", "l"); await s1.sync("edit"); await s2.sync("poll"); assert(!s2.files.has("late.md"));
  s1.p.settings.needsFullMark = true; s1.p.settings.cloudMode = "parallel"; await s1.sync(); await s2.sync("poll"); assert(s2.files.has("late.md"));
  console.log("0.7.2 checks passed");
  // status text and notifications
  const u = await device("U", { folder: "u" }); u.layout(); u.write("n.md", "1"); globalThis.notices = [];
  u.p.userAsked = true; await u.sync();
  assert(notices.some((m) => m.includes("синхронизация завершена")), notices.join());
  assert(u.p.ui.describe().label.startsWith("VaultSync ✓"));
  globalThis.notices = []; u.write("n.md", "2"); await u.sync("edit"); assert.strictEqual(notices.length, 0, "automatic runs are silent");
  u.p.settings.notifyFileNames = true; u.write("n.md", "3"); await u.sync("edit"); assert(notices[0].includes("n.md")); u.p.settings.notifyFileNames = false;
  const request = obsidian.requestUrl; obsidian.requestUrl = async () => { throw new Error("down"); }; globalThis.notices = [];
  u.write("n.md", "4"); await u.p.markTail; await u.p.synchronize(["edit"]).catch(noop); u.write("n.md", "5"); await u.p.markTail; await u.p.synchronize(["edit"]).catch(noop);
  assert.strictEqual(notices.length, 1, "one notice for a repeated failure: " + notices.join()); assert.strictEqual(u.p.ui.describe().state, "error");
  obsidian.requestUrl = request; globalThis.notices = []; await u.sync(); assert(notices.some((m) => m.includes("снова доступно")), notices.join());
  u.write("n.md", "6"); await u.p.markTail; const run = u.p.synchronize(["edit"]); u.p.cancelSync(); await run; assert(notices.some((m) => m.includes("остановлена")));
  await u.sync(); assert.strictEqual(yandex.files.get("app:/u/n.md").toString(), "6");
  console.log("status and notification checks passed");
  // dry run reads only
  const q = await device("Q", { folder: "q" }); q.layout(); q.write("a.md", "1"); globalThis.notices = [];
  await q.p.dryRun(); assert(![...yandex.files.keys()].some((k) => k.startsWith("app:/q/")), "nothing uploaded"); assert.strictEqual(notices.length, 0, notices.join());
  await q.sync(); q.write("a.md", "2"); await q.p.markTail; const sent = yandex.log.length; const snapshot = JSON.stringify(q.p.settings.state);
  await q.p.dryRun(); assert(yandex.log.slice(sent).every((l) => l.startsWith("GET "))); assert.strictEqual(yandex.files.get("app:/q/a.md").toString(), "1"); assert.strictEqual(JSON.stringify(q.p.settings.state), snapshot);
  console.log("dry run checks passed");
  // first copy in one direction
  for (const [kind, extra] of [["yandex", {}], ["webdav", { cloud: "webdav", webdav: { url: "https://dav.test/dav", username: "u", folder: "V", probe: null } }]]) {
    dav = davServer(true);
    const mk = async (name) => { const x = await device(name, { folder: "copy-" + kind, syncEnabled: false, ...structuredClone(extra) }); if (kind === "webdav") { x.p.firstSetup = async () => {}; await x.p.connectWebdav("pw"); } x.layout(); return x; };
    const src = await mk("SRC"), dst = await mk("DST");
    src.write("a.md", "A"); src.write("f/b.md", "B"); await src.p.markTail;
    assert(await src.p.initialCopy("upload", false), kind + " upload " + JSON.stringify(src.p.lastErrors)); assert(src.p.settings.initialized);
    dst.write("own.md", "mine"); dst.write("a.md", "old A"); await dst.p.markTail;
    assert(await dst.p.initialCopy("download", false), JSON.stringify(dst.p.lastErrors));
    assert.strictEqual(dst.text("a.md"), "A"); assert.strictEqual(dst.text("f/b.md"), "B"); assert.strictEqual(dst.text("own.md"), "mine", "copy deletes nothing");
    assert(dst.backups().some((k) => dst.text(k) === "old A"), "replaced file kept");
    assert(await dst.p.initialCopy("download", true)); assert(!dst.files.has("own.md"), "mirror deletes"); assert(dst.backups().some((k) => dst.text(k) === "mine"));
    await dst.p.setSyncEnabled(true); await dst.p.scheduler.waitForIdle(); await dst.sync(); assert.strictEqual(dst.text("a.md"), "A");
    // empty source is never mirrored
    const empty = await mk("EMPTY"); empty.p.settings[kind === "webdav" ? "webdav" : "folderMode"]; 
    assert.strictEqual(await empty.p.initialCopy("upload", true), false, "empty device cannot wipe the cloud");
    const other = await mk("OTHER"); other.write("zzz.md", "z"); await other.p.markTail; assert(await other.p.initialCopy("upload", true)); 
    const after = await mk("AFTER"); assert(await after.p.initialCopy("download", false)); assert.deepStrictEqual([...after.files.keys()].filter((k) => !k.startsWith(".")), ["zzz.md"], "cloud mirrors the device");
  }
  console.log("first copy checks passed");
  // a failing first synchronization shows one lasting message and waits
  const bad = await device("BAD", { folder: "bad", syncEnabled: false }); bad.layout(); bad.p.holdUntil = 0; bad.write("x.md", "1"); await bad.p.markTail;
  const good = obsidian.requestUrl; obsidian.requestUrl = async () => ({ status: 403, json: {}, headers: {} }); globalThis.notices = [];
  await bad.p.setSyncEnabled(true); await new Promise((r) => setTimeout(r, 100)); await bad.p.scheduler.waitForIdle();
  const starts = () => bad.p.log.entries.filter((e) => e.code === "start").length, first = starts(), realNow = Date.now;
  Date.now = () => realNow() + 36e5; for (let i = 0; i < 5; i++) await bad.p.tick(); Date.now = realNow;
  assert.strictEqual(starts(), first, "no automatic repeats"); assert.strictEqual(notices.length, 1, notices.join()); assert(notices[0].includes("Первая синхронизация не завершена"));
  obsidian.requestUrl = good; bad.p.requestSync("full"); await new Promise((r) => setTimeout(r, 300)); await bad.p.scheduler.waitForIdle(); assert(bad.p.settings.initialized, "retry works " + bad.p.statusKey);
  // running label moves even for a single file
  bad.p.ui.begin(true, "kindQuick"); bad.p.ui.plan(1); const a1 = bad.p.ui.describe().label; bad.p.ui.tick(); assert.notStrictEqual(bad.p.ui.describe().label, a1); assert(a1.includes("0/1")); bad.p.ui.finish();
  console.log("first setup checks passed");
  // conflicts: reason in the log, both versions by default, newer by choice
  for (const [kind, extra] of [["yandex", {}], ["webdav", { cloud: "webdav", webdav: { url: "https://dav.test/dav", username: "u", folder: "V", probe: null } }], ["dated", { cloud: "webdav", webdav: { url: "https://dav.test/dav", username: "u", folder: "V", probe: null } }]]) {
    dav = davServer(true); dav.dated = kind === "dated";
    const mk = async (name) => { const x = await device(name, { folder: "cf-" + kind, ...structuredClone(extra) }); if (extra.cloud) { x.p.firstSetup = async () => {}; await x.p.connectWebdav("pw"); } x.layout(); return x; };
    const pc = await mk("PC"), ph = await mk("PHONE");
    const clock = Date.now; let ahead = 0; Date.now = () => clock() + ahead;
    pc.write("n.md", "base"); await pc.sync(); await ph.sync();
    const clash = async (first, second) => { first.write("n.md", "first " + first.p.settings.device + ahead); await new Promise((r) => setTimeout(r, 5)); second.write("n.md", "second" + ahead); await first.p.markTail; await second.p.markTail; await first.sync("edit"); await second.p.synchronize(["edit"]); await second.sync(); };
    await clash(ph, pc);
    assert([...pc.files.keys()].some((k) => k.includes("(conflict из облака PC")), kind + " named copy");
    assert(pc.p.log.text("ru").includes("изменены обе стороны") || pc.p.log.text("ru").includes("локальный файл не совпадает"), pc.p.log.text("ru").slice(-600));
    for (const x of [pc, ph]) x.p.settings.conflictPolicy = "newer";
    await ph.sync(); await pc.sync();
    // the phone edits later than the computer; the time travels in the journal for every cloud
    const copies = () => [...pc.files.keys()].filter((k) => k.includes("(conflict")).length, before = copies();
    pc.write("n.md", "older pc"); pc.files.get("n.md").m = Date.now() - 6e5;
    ph.write("n.md", "newer phone"); ph.files.get("n.md").m = Date.now() - 6e4;
    await ph.p.markTail; await pc.p.markTail; await ph.sync("edit"); await pc.p.synchronize(["edit"]); await pc.sync();
    assert.strictEqual(pc.text("n.md"), "newer phone", kind + " " + pc.p.log.text("en").slice(-500)); assert.strictEqual(copies(), before); assert(pc.backups().some((k) => pc.text(k) === "older pc"), "loser kept");
    // always one side
    for (const [policy, expected] of [["local", "mine"], ["remote", "theirs"]]) {
      pc.p.settings.conflictPolicy = policy; await ph.sync();
      ph.write("n.md", "theirs" + policy); pc.write("n.md", "mine" + policy); await ph.p.markTail; await pc.p.markTail; await ph.sync("edit"); await pc.p.synchronize(["edit"]); await pc.sync();
      assert.strictEqual(pc.text("n.md"), expected + policy, kind + " " + policy);
    }
    // ask: the file waits, others go on; the answer is applied only if nothing changed
    pc.p.settings.conflictPolicy = "ask"; let opened = 0; pc.p.showConflicts = () => opened++; await ph.sync();
    ph.write("n.md", "cloud side"); pc.write("n.md", "my side"); pc.write("other.md", "goes on" + kind); await ph.p.markTail; await pc.p.markTail; await ph.sync("edit"); await pc.p.synchronize(["edit"]); await pc.sync();
    assert.strictEqual(pc.text("n.md"), "my side"); assert.strictEqual(pc.p.conflictCount, 1); assert.strictEqual(opened, 1, "asked once"); await ph.sync(); assert.strictEqual(ph.text("other.md"), "goes on" + kind);
    pc.p.decide("n.md", "remote"); ph.write("n.md", "changed again"); await ph.p.markTail; await ph.sync("edit"); await pc.sync(); assert.strictEqual(pc.text("n.md"), "my side", "stale answer not applied"); assert.strictEqual(opened, 2);
    pc.p.decide("n.md", "remote"); await pc.sync(); assert.strictEqual(pc.text("n.md"), "changed again"); assert.strictEqual(pc.p.conflictCount, 0);
    pc.p.settings.conflictPolicy = "newer";
    Date.now = clock;
  }
  console.log("conflict checks passed");
  // first connection: folder named after the vault, explained choices, counts
  for (const [kind, extra] of [["yandex", { folder: void 0 }], ["webdav", { cloud: "webdav", webdav: { url: "https://dav.test/dav", username: "u", folder: "VaultSync", probe: null } }]]) {
    dav = davServer(true);
    const w = await device("W", { syncEnabled: false, connectionId: "", ...structuredClone(extra) });
    w.app.vault.getName = () => "Мои заметки: дом";
    w.layout(); const asked = []; let pick = null;
    const realWizard = w.p.firstSetup.bind(w.p); w.p.firstSetup = async () => {};
    if (kind === "webdav") await w.p.connectWebdav("pw"); else await w.p.connected();
    assert.strictEqual(w.p.folderName, "VaultSync/Мои заметки- дом");
    assert.deepStrictEqual(await w.p.createCloudFolder("", "made-" + kind), "made-" + kind);
  }
  console.log("first connection checks passed");
  // an update keeps the switch; lost history keeps it too and says why
  const k = await device("K", { folder: "keep" }); k.layout(); k.write("a.md", "1"); await k.sync();
  const reload = async (data) => { const q = new Plugin({ ...k.app, data }); await q.onload(); return q; };
  let again = await reload(structuredClone(k.app.data)); assert(again.settings.syncEnabled && again.settings.initialized, "plain update");
  globalThis.notices = []; again = await reload({ ...structuredClone(k.app.data), secretId: "vaultsync-" + "f".repeat(16), storageVersion: 1 });
  assert(again.settings.syncEnabled && !again.settings.initialized, "history lost"); assert(notices.some((m) => m.includes("история синхронизации не найдена")), notices.join()); assert(again.log.entries.some((e) => e.code === "historyLost"));
  globalThis.notices = []; again = await reload({ ...structuredClone(k.app.data), folder: "../bad" }); assert(!again.settings.syncEnabled && again.log.entries.some((e) => e.code === "offFolder"));
  // the switch only switches: no copy window
  let windows = 0; k.p.openCopyDialog = async () => windows++; k.p.firstSetup = k.p.openCopyDialog; await k.p.setSyncEnabled(false); await k.p.setSyncEnabled(true); assert.strictEqual(windows, 0);
  console.log("update checks passed");
  // switching cloud starts over and deletes nothing by old history
  const count = a.files.size; await a.p.switchCloud("webdav"); assert.strictEqual(a.p.settings.initialized, false); assert.strictEqual(Object.keys(a.p.settings.state).length, 0); assert.strictEqual(a.files.size, count);
  console.log("full checks passed");
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
