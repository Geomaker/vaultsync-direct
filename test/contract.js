/* Contract every registered cloud must pass, plus the shared sign-in. To add a cloud, add its fake to FAKES. */
/* Based on the end-to-end harness: startup, outside changes, backups, log, both clouds. */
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

const { CLOUDS } = require("./clouds.bundle.js");
const { fakeDropbox } = require("./dropbox-server.js");
let box = fakeDropbox();
const viaBox = obsidian.requestUrl;
obsidian.requestUrl = async (r) => /dropbox(api)?\.com/.test(r.url) ? box.handle(r) : viaBox(r);
const FAKES = {
  yandex: { settings: {}, reset() {} },
  dropbox: { settings: { cloud: "dropbox", dropbox: { folder: "V" } }, reset() { box = fakeDropbox(); }, signIn: (x) => x.secrets.set(x.p.settings.secretId + "-dropbox", JSON.stringify({ accessToken: "T", refreshToken: "R", expiresAt: 9e15 })) },
  webdav: { settings: { cloud: "webdav", webdav: { url: "https://dav.test/dav", username: "u", folder: "V", probe: null } }, reset() { dav = davServer(true); } }
};
const bytes = (t) => new TextEncoder().encode(t), text = (b) => new TextDecoder().decode(b);
(async () => {
  for (const [id, cloud] of Object.entries(CLOUDS)) {
    const fake = FAKES[id];
    assert(fake, "no fake server for cloud " + id);
    for (const field of ["title", "test", "minPollMs", "contentSha256", "copies", "permanentDelete", "getFolder", "setFolder", "folderValid", "root", "identity", "confirmEncryptionTarget", "isConnected", "createStore", "connect", "render", "portable", "parsePortable", "applyPortable"]) assert(cloud[field] !== void 0, id + " lacks " + field);
    fake.reset();
    const mk = async (name) => { const x = await device(name, { folder: "contract", ...structuredClone(fake.settings) }); if (id === "webdav") { x.p.firstSetup = async () => {}; await x.p.connectWebdav("pw"); } fake.signIn?.(x); x.layout(); return x; };
    const a = await mk("A"), b = await mk("B");
    const store = a.p.diskAt(a.p.configuredRoot(id === "webdav" ? "raw" : "raw"));
    await store.ensureRoot?.();
    const first = await store.write("d/\u0444 1.md", bytes("one"), null);
    assert.strictEqual((await store.stat("d/\u0444 1.md")).revision, first.revision);
    assert.deepStrictEqual((await store.list()).map((e) => e.path), ["d/\u0444 1.md"]);
    assert.strictEqual(text(await store.read("d/\u0444 1.md", first.revision)), "one");
    await assert.rejects(store.write("d/\u0444 1.md", bytes("x"), null), "no blind overwrite of a new file");
    const second = await store.write("d/\u0444 1.md", bytes("two"), first.revision);
    await assert.rejects(store.write("d/\u0444 1.md", bytes("x"), first.revision), "stale version refused");
    await assert.rejects(store.trash("d/\u0444 1.md", first.revision), "stale delete refused");
    if (store.capabilities.move) { const moved = await store.move("d/\u0444 1.md", "e/2.md", second.revision); assert.strictEqual(await store.stat("d/\u0444 1.md"), null); await store.trash("e/2.md", moved.revision); }
    else await store.trash("d/\u0444 1.md", second.revision);
    assert.deepStrictEqual(await store.list(), []);
    await store.put("j/own.json", bytes("1")); await store.put("j/own.json", bytes("2"));
    assert.strictEqual(text(await store.download("j/own.json")), "2");
    assert.deepStrictEqual((await store.listFolder("j")).map((e) => e.name), ["own.json"]);
    assert.deepStrictEqual(await store.listFolder("missing", true), []);
    await store.remove("j/own.json"); assert.deepStrictEqual(await store.listFolder("j"), []);
    // two devices through the whole plugin
    for (let i = 0; i < 5; i++) a.write("n/" + i + ".md", "v" + i);
    await a.sync(); await b.sync();
    a.write("n/0.md", "new"); a.move("n/1.md", "m.md"); a.remove("n/2.md"); await a.sync("edit"); await b.sync("poll");
    assert.strictEqual(b.text("n/0.md"), "new"); assert.strictEqual(b.text("m.md"), "v1"); assert(!b.files.has("n/1.md") && !b.files.has("n/2.md"));
    a.write("n/3.md", "from a"); b.write("n/3.md", "from b"); await a.sync("edit"); await b.p.markTail; await b.p.synchronize(["edit"]); await b.sync();
    assert([...b.files.keys()].some((k) => k.includes("(conflict")), "conflict kept");
    console.log(id + ": contract passed");
  }
  // shared browser sign-in
  const p = (await device("S", { folder: "s" })).p;
  let opened; window.open = (url) => opened = new URL(url);
  await p.connect();
  assert.strictEqual(opened.host, "oauth.yandex.ru"); assert.strictEqual(opened.searchParams.get("code_challenge_method"), "S256"); assert.strictEqual(opened.searchParams.get("scope"), "cloud_api:disk.app_folder"); assert(!opened.searchParams.has("client_secret"));
  const real = obsidian.requestUrl; let sent;
  obsidian.requestUrl = async (r) => r.url === "https://oauth.yandex.ru/token" ? (sent = new URLSearchParams(r.body), { status: 200, headers: {}, json: { access_token: "A", refresh_token: "R", expires_in: 1 } }) : real(r);
  p.firstSetup = async () => {}; if (p.settingsTab) p.settingsTab.display = () => {};
  const before = p.settings.connectionId;
  await p.finishAuth("code", opened.searchParams.get("state"));
  assert.strictEqual(p.statusKey, "connected"); assert.notStrictEqual(p.settings.connectionId, before); assert(sent.get("code_verifier") && !sent.has("client_secret"));
  assert.strictEqual(await p.token(), "A"); assert.strictEqual(sent.get("grant_type"), "refresh_token", "expired token is refreshed");
  globalThis.notices = []; await p.connect(); await p.finishAuth("code", "wrong-state"); assert(notices.length, "bad state reported");
  p.disconnect(); assert(!p.isConnected()); await assert.rejects(p.token(), /Connect Yandex Disk first/);
  console.log("sign-in checks passed");
  {
  // Yandex upload in parts: resumes after a server error, verifies, never overwrites a changed file
  const yp = (await device("YP", { folder: "parts" })).p; yp.settings.chunked = { yandex: true }; yandex.breakAt = 0;
  const ys = () => { const st = yp.diskAt(yp.configuredRoot()); st.chunk = 16; st.chunkFrom = 32; return st; };
  await ys().ensureRoot(); const big = new Uint8Array(100).map((_, i) => i);
  yandex.ranges = []; const y1 = await ys().write("big.bin", big, null); assert.strictEqual(yandex.ranges.length, 7, yandex.ranges.join()); assert.strictEqual(yandex.files.get("app:/parts/big.bin").length, 100);
  const bigger = big.map((v) => v + 1); yandex.breakAt = 48; const lim = yp.limiter; yp.limiter = new lim.constructor(4, async () => {}); 
  let failed = false; const st1 = ys(); const realT = st1.transport; st1.transport = async (r) => r.headers?.["Content-Range"]?.startsWith("bytes 48-") && !failed ? (failed = true, { status: 503 }) : realT(r);
  yandex.breakAt = 0; await assert.rejects(st1.write("big.bin", bigger, y1.revision));
  yandex.ranges = []; const y2 = await ys().write("big.bin", bigger, y1.revision); assert.strictEqual(yandex.ranges[0], "bytes 48-63/100", "continued: " + yandex.ranges.join()); assert.strictEqual(y2.size ?? 100, 100);
  assert.deepStrictEqual([...yandex.files.get("app:/parts/big.bin")], [...bigger]);
  await assert.rejects(ys().write("big.bin", big, y1.revision), /changed/i);
  // folders can be created and listed in every cloud
  assert.strictEqual(await yp.createCloudFolder("", "Новая"), "Новая"); assert((await yp.cloud.browse(yp, "")).folders.includes("Новая"));
  await assert.rejects(yp.createCloudFolder("", "Новая"), /already exists/); await assert.rejects(yp.createCloudFolder("", "a/b"), /Invalid/);
  console.log("Yandex parts and folder checks passed");
  }
  // Dropbox: sign-in, shared refresh, request counts, Russian names
  box = fakeDropbox();
  const d = await device("D", { cloud: "dropbox", dropbox: { folder: "VaultSync" } }); const q = d.p;
  q.firstSetup = async () => {}; if (q.settingsTab) q.settingsTab.display = () => {};
  await q.switchCloud("yandex"); await q.switchCloud("dropbox");
  const { CLOUDS: C } = require("./clouds.bundle.js"); let url; window.open = (x) => url = new URL(x);
  await C.dropbox.connect(q);
  assert.strictEqual(url.host, "www.dropbox.com"); assert.strictEqual(url.searchParams.get("client_id"), "u9vc7ok7ait87bm"); assert.strictEqual(url.searchParams.get("token_access_type"), "offline"); assert.strictEqual(url.searchParams.get("redirect_uri"), "obsidian://vaultsync-direct-auth"); assert(!url.searchParams.has("client_secret"));
  let grants = 0; const base = obsidian.requestUrl;
  obsidian.requestUrl = async (r) => r.url === "https://api.dropboxapi.com/oauth2/token" ? (grants++, assert(!r.body.includes("client_secret")), { status: 200, headers: {}, json: { access_token: "A" + grants, refresh_token: "R", expires_in: grants === 1 ? 1 : 14400 } }) : base(r);
  await q.finishAuth("code", url.searchParams.get("state"));
  assert.strictEqual(q.statusKey, "connected"); assert(C.dropbox.isConnected(q));
  await Promise.all([C.dropbox.token(q), C.dropbox.token(q), C.dropbox.token(q)]); assert.strictEqual(grants, 2, "one refresh for parallel requests");
  q.settings.syncEnabled = true; d.layout(); for (let i = 0; i < 40; i++) d.write("Папка/заметка " + i + ".md", "т" + i); await d.sync();
  await d.sync("poll"); const idle = await d.sync("poll"); d.write("Папка/заметка 0.md", "новое"); const edit = await d.sync("edit");
  d.write("новая.md", "x"); const added = await d.sync("edit"); d.remove("новая.md"); const removed = await d.sync("edit");
  console.log("dropbox requests: idle", idle, "edit", edit, "new", added, "delete", removed);
  assert(box.files.has("/vaultsync/папка/заметка 0.md")); assert.strictEqual(idle, 1);
  for (const [mode, expected] of [["turns", 3], ["single", 1]]) {
    q.settings.cloudMode = mode; q.forceFull = true; await d.sync("poll"); d.write("Папка/заметка 1.md", mode); const n = await d.sync("edit");
    assert.strictEqual(n, expected, mode + " " + n); assert.strictEqual(C.dropbox.requests[mode], n);
  }
  assert.strictEqual(C.dropbox.requests.parallel, edit);
  // upload in parts: resumes after a break, checks the version at the end
  q.settings.cloudMode = "parallel"; q.settings.chunked = { dropbox: true }; assert.strictEqual(C.dropbox.maxUpload(q.settings), 0);
  const big = new Uint8Array(100).map((_, i) => i), make = () => { const st = C.dropbox.createStore(q, "VaultSync", new Set()); st.chunk = 16; st.chunkFrom = 32; return st; };
  box.log = []; const e1 = await make().write("big.bin", big, null); assert.strictEqual(e1.size, 100); assert(box.log.filter((l) => l.includes("upload_session")).length === 7, box.log.join());
  const bigger = big.map((v) => v + 1); box.breakAt = 48; await assert.rejects(make().write("big.bin", bigger, e1.revision));
  box.log = []; const st = make(); st.parts = q.uploadSessions("dropbox|" + q.settings.connectionId + "|VaultSync");
  const saved = await st.parts.load("big.bin"); assert(saved && saved.offset >= 48, "progress kept after a server error: " + JSON.stringify(saved));
  const e2 = await st.write("big.bin", bigger, e1.revision); assert(!box.log.some((l) => l.endsWith("start")), "continued, not restarted"); assert.strictEqual(e2.size, 100);
  assert.strictEqual(await st.parts.load("big.bin") ?? null, null);
  await assert.rejects(make().write("big.bin", big, e1.revision), /Remote file changed/);
  assert.deepStrictEqual([...box.files.get("/vaultsync/big.bin").data], [...bigger]);
  console.log("upload in parts checks passed");
  C.dropbox.disconnect(q); assert(!C.dropbox.isConnected(q)); await assert.rejects(C.dropbox.token(q), /Connect Dropbox first/);
  console.log("dropbox checks passed");
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
