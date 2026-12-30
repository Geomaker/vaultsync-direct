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

const { JSDOM } = require("jsdom");
const doc = new JSDOM("<body></body>").window.document, H = doc.defaultView.HTMLElement.prototype;
H.createEl = function(tag, o = {}) { const e = doc.createElement(tag); if (o.text !== void 0) e.textContent = o.text; if (o.cls) e.className = o.cls; for (const [k, v] of Object.entries(o.attr || {})) e.setAttribute(k, v); this.appendChild(e); return e; };
H.createDiv = function(o) { return this.createEl("div", o); }; H.empty = function() { this.textContent = ""; }; H.addClass = function(c) { this.classList.add(c); }; H.setText = function(t) { this.textContent = t; };
const stack = [];
obsidian.Setting = class { constructor(el) { this.el = el.createDiv(); } setName() { return this; } setDesc() { return this; }
  addButton(f) { const node = this.el.createEl("button"), c = { setButtonText: (t) => (node.textContent = t, c), setCta: () => c, onClick: (h) => (node.addEventListener("click", h), c) }; f(c); return this; } };
obsidian.Modal.prototype.open = function() { this.modalEl = doc.body.createDiv(); this.contentEl = this.modalEl.createDiv(); stack.push(this); this.onOpen?.(); };
obsidian.Modal.prototype.close = function() { const i = stack.indexOf(this); if (i < 0) return; stack.splice(i, 1); this.onClose?.(); this.modalEl.remove(); };
const top = () => stack.at(-1), buttons = () => [...top().contentEl.querySelectorAll("button")], text = () => top()?.contentEl.textContent ?? "";
const click = async (label) => { const b = buttons().find((x) => x.textContent === label); assert(b, "no button " + label + " in " + buttons().map((x) => x.textContent).join("|")); assert(!b.disabled, label + " disabled"); b.dispatchEvent(new doc.defaultView.Event("click")); await new Promise((r) => setTimeout(r, 60)); };
(async () => {
  const src = await device("SRC", { folder: "cm" }); src.layout();
  for (let i = 0; i < 6; i++) src.write("d" + i + "/n.md", "cloud " + i); src.p.preApproved = true; await src.sync();
  const x = await device("X", { folder: "cm", syncEnabled: false }); x.layout(); x.write("own.md", "mine"); await x.p.markTail;
  let reads = 0; const list = x.app.vault.adapter.list; x.app.vault.adapter.list = async (f) => { reads++; return list(f); };
  const before = yandex.count;
  const closed = x.p.openCopyDialog();
  assert.strictEqual(reads, 0, "nothing is counted on opening"); assert.strictEqual(yandex.count, before, "no requests on opening");
  assert(text().includes("Как синхронизировать с облаком?") && text().includes("Если облако пустое") && top().modalEl.classList.contains("vaultsync-modal"));
  await click("Подсчитать файлы"); assert(text().includes("Файлов на устройстве: 1, в облаке: 6"), text().slice(0, 300));
  // check first, then run
  await click("Из облака на устройство: копировать"); await click("Проверить изменения");
  assert(text().includes("Добавить: 6") && text().includes("+ d0/n.md"), text().slice(0, 400)); assert.strictEqual(x.files.has("d0/n.md"), false, "checking changes nothing");
  await click("Назад"); await click("Назад");
  // stopping a check leaves everything as it was
  await click("Из облака на устройство: копировать");
  const slow = obsidian.requestUrl; obsidian.requestUrl = async (r) => { await new Promise((z) => setTimeout(z, 40)); return slow(r); };
  const b = buttons().find((q) => q.textContent === "Проверить изменения"); b.dispatchEvent(new doc.defaultView.Event("click")); await new Promise((r) => setTimeout(r, 20));
  assert(text().includes("На устройстве:"), text()); await click("Остановить"); await new Promise((r) => setTimeout(r, 500));
  assert(buttons().some((q) => q.textContent === "Выполнить без проверки") && !x.files.has("d0/n.md")); obsidian.requestUrl = slow;
  // run without checking asks first
  await click("Назад"); await click("Из облака на устройство: зеркало"); await click("Выполнить без проверки");
  assert(text().includes("Лишние файлы будут удалены, их список вы не видели")); await click("Отмена"); assert(x.files.has("own.md"), "cancelled: nothing deleted");
  await click("Выполнить без проверки"); await click("Удалить и продолжить"); await new Promise((r) => setTimeout(r, 400)); await closed;
  assert(!x.files.has("own.md") && x.text("d5/n.md") === "cloud 5", JSON.stringify(x.p.lastErrors)); assert(x.backups().some((k) => x.text(k) === "mine"), "deleted file kept");
  assert(x.p.settings.initialized && x.p.log.text("ru").includes("Выполнено без проверки"));
  // the same window later: merge runs without asking the first-merge question again
  const y = await device("Y", { folder: "cm", syncEnabled: false }); y.layout(); y.write("y.md", "y"); await y.p.markTail;
  const done = y.p.openCopyDialog(); await click("Объединить обе стороны"); await click("Выполнить без проверки"); await click("Продолжить");
  await new Promise((r) => setTimeout(r, 600)); await y.p.scheduler.waitForIdle(); await done;
  assert.strictEqual(stack.length, 0, "no second confirmation: " + text()); assert(y.p.settings.initialized && y.files.has("d0/n.md") && yandex.files.has("app:/cm/y.md"), y.p.statusKey);
  // a typed folder path
  const answers = []; const applying = x.p.applyFolder("cm/new"); await new Promise((r) => setTimeout(r, 60)); assert(text().includes("нет. Создать?"), text()); await click("Подтвердить"); assert(text().includes("Выбрать cm/new?")); await click("Подтвердить"); assert.strictEqual(await applying, true);
  assert.strictEqual(x.p.folderName, "cm/new"); assert(yandex.dirs.has("app:/cm/new")); assert.strictEqual(x.p.settings.initialized, false); assert.strictEqual(await x.p.applyFolder("../bad"), false);
  console.log("copy window checks passed");
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
