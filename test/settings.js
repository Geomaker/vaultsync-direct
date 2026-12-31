require("fake-indexeddb/auto");
const assert = require("assert"), Module = require("module");
const { JSDOM } = require("jsdom");
const dom = new JSDOM("<div class=pane></div>"), doc = dom.window.document;
const H = dom.window.HTMLElement.prototype;
H.createEl = function(tag, o = {}) { const e = doc.createElement(tag); if (o.text !== void 0) e.textContent = o.text; if (o.cls) e.className = o.cls; for (const [k, v] of Object.entries(o.attr || {})) e.setAttribute(k, v); this.appendChild(e); return e; };
H.createDiv = function(o) { return this.createEl("div", o); };
H.empty = function() { this.textContent = ""; this.scrollTop = 0; };
H.addClass = function(c) { this.classList.add(c); };
H.setText = function(t) { this.textContent = t; };
const controls = [];
const control = (box, extra = {}) => Object.assign({ inputEl: box, setValue(v) { box.value = v; box.checked = v; return this; }, setDisabled(v) { this.disabled = v; return this; }, onChange(f) { this.fire = f; return this; }, addOptions() { return this; }, setDisabled(v) { this.disabled = v; return this; }, setButtonText(t) { this.label = t; return this; }, setCta() { return this; }, onClick(f) { this.click = f; return this; } }, extra);
class Setting {
  constructor(el) { this.el = el.createDiv({ cls: "setting-item" }); this.nameEl = this.el.createDiv(); }
  setName(n) { this.name = n; this.nameEl.textContent = n; return this; } setClass(c) { this.el.classList.add(c); return this; } setDesc(d) { this.el.createDiv({ text: d }); return this; } setHeading() { return this; }
  add(kind, f, tag = "input") { const c = control(this.el.createEl(tag), { kind, owner: this }); controls.push(c); f(c); return this; }
  addText(f) { return this.add("text", f); } addTextArea(f) { return this.add("area", f, "textarea"); } addToggle(f) { return this.add("toggle", f); } addDropdown(f) { return this.add("drop", f); } addButton(f) { return this.add("button", f, "button"); }
}
const noop = () => {}, notices = [];
let tabInstance, ribbons = [];
class Base {
  constructor(app) { this.app = app; } async loadData() { return this.app.data; } async saveData(d) { this.app.data = d; }
  register() {} addSettingTab(t) { tabInstance = t; } addStatusBarItem() { return { setText: noop }; } addCommand() {} removeCommand() {}
  addRibbonIcon(icon, label) { const r = { icon, label, remove() { this.gone = true; }, setAttribute: noop }; ribbons.push(r); return r; }
  registerEvent() {} registerDomEvent() {} registerObsidianProtocolHandler() {} registerInterval() {}
}
const obsidian = { Setting, Plugin: Base, TFile: class {}, setIcon: noop, getLanguage: () => "ru", Platform: { isMobile: false },
  PluginSettingTab: class { constructor(app) { this.app = app; this.containerEl = doc.querySelector(".pane").createEl("div"); } },
  Notice: class { constructor(m) { notices.push(m); } hide() {} },
  Modal: class { open() { this.contentEl = doc.createElement("div"); queueMicrotask(() => this.finish?.(true)); } close() {} } };
const load = Module._load;
Module._load = function(n, ...r) { return n === "obsidian" ? obsidian : load.call(this, n, ...r); };
let clip = "";
Object.defineProperty(globalThis, "navigator", { value: { onLine: true, clipboard: { readText: async () => clip, writeText: async (t) => clip = t } }, configurable: true });
globalThis.window = { setInterval: () => 0, clearInterval: noop, setTimeout: () => 0, clearTimeout: noop };
globalThis.document = { visibilityState: "visible" };
const Plugin = require("../main.js").default;
const settle = () => new Promise((r) => setTimeout(r, 30));
(async () => {
  const app = { data: { secretId: "vaultsync-0123456789abcdef", schedule: { profile: "automatic", editDelayMs: 3000, pollIntervalMs: 300000, fullIntervalMs: 86400000, allowMetered: false } },
    vault: { adapter: {}, configDir: ".obsidian", on: noop }, workspace: { onLayoutReady: noop, on: noop }, secretStorage: { getSecret: () => null, setSecret: noop }, loadLocalStorage: () => null, saveLocalStorage: noop };
  const p = new Plugin(app);
  await p.onload();
  assert(p.settings.wifiOnly && !("allowMetered" in p.settings.schedule), "old metered switch migrated");
  assert.strictEqual(ribbons.length, 2);
  const tab = tabInstance, el = tab.containerEl;
  const internal = ["setting", "id", "name", "navEl", "icon", "containerEl", "app", "plugin", "hide", "update", "getSettingDefinitions", "getControlValue", "setControlValue"];
  const own = Object.getOwnPropertyNames(Object.getPrototypeOf(tab));
  assert.deepStrictEqual(own.filter((n) => internal.includes(n)), [], "no clash with Obsidian names");
  Object.assign(tab, { setting: {}, id: "vaultsync-direct", name: "VaultSync Direct", navEl: {}, icon: "gear" });
  const find = (name, kind) => [...controls].reverse().find((c) => c.owner.name === p.t(name) && (!kind || c.kind === kind));
  const type = async (name, value) => { const c = find(name); c.inputEl.value = value; c.inputEl.dispatchEvent(new dom.window.Event("change")); await settle(); return c; };
  assert.deepStrictEqual(p.settings.exclude, ["Thumbs.db", "desktop.ini", "~$*"]);
  tab.display();
  assert(el.textContent.includes(".obsidian") && el.textContent.includes("Исключается всегда"));
  assert.strictEqual(el.querySelectorAll("details").length, 6);
  assert(!el.textContent.includes(p.t("sectionFailed")));
  for (const key of ["language", "cloud", "cloudMode", "startDelay", "maxRequests", "statusLabel", "massPercent", "exclude", "alwaysExcluded", "backups", "logTitle", "portable"]) assert(el.textContent.includes(p.t(key)), key);
  // every control survives use, and rebuilding keeps the position
  el.scrollTop = 700; await find("cloudMode").fire("turns"); await settle(); assert.strictEqual(el.scrollTop, 700, "scroll kept");
  for (const [name, value] of [["language", "en"], ["language", "ru"], ["profile", "economy"], ["profile", "manual"], ["profile", "automatic"], ["cloudMode", "single"], ["cloudMode", "parallel"], ["cloud", "webdav"]]) {
    el.scrollTop = 500; await find(name).fire(value); await settle(); assert.strictEqual(el.scrollTop, 500, name);
  }
  await type("davUrl", "http://x"); assert.strictEqual(p.settings.webdav.url, ""); await type("davUrl", "https://x/dav"); assert.strictEqual(p.settings.webdav.url, "https://x/dav");
  await find("cloud").fire("yandex"); await settle();
  await type("massCount", "25"); assert.strictEqual(p.settings.massDeleteCount, 25);
  const bad = await type("massPercent", "500"); assert.strictEqual(p.settings.massDeletePercent, 20); assert.strictEqual(bad.inputEl.value, "20");
  await type("editDelay", "7"); assert.strictEqual(p.settings.schedule.editDelayMs, 7000);
  await type("statusLabel", "Sync"); await type("exclude", "a\nb"); assert.deepStrictEqual(p.settings.exclude, ["a", "b"]);
  for (const c of controls.filter((c) => c.kind === "toggle")) if (c.owner.name !== p.t("enableSync")) { c.fire(true); await settle(); }
  ribbons.length = 0; await find("ribbonFullIcon").fire("cloud"); await settle(); assert.deepStrictEqual(ribbons.map((r) => r.icon), ["refresh-cw", "cloud"]);
  ribbons.length = 0; await find("ribbonSync").fire(false); await settle(); assert.strictEqual(ribbons.length, 1);
  tab.display(); tab.vsFilter("wi-fi");
  const visible = [...el.querySelectorAll("details:not(.vaultsync-hidden) .setting-item:not(.vaultsync-hidden)")];
  assert.strictEqual(visible.length, 1); tab.vsFilter("");
  // long rows stack, the rules field is wide, the log opens newest first
  tab.display();
  assert(el.querySelectorAll(".vaultsync-stack").length >= 4); assert(el.querySelector(".vaultsync-wide textarea").rows === 6);
  assert(el.textContent.includes(p.t("copyMerge")));
  p.log.add("walk"); p.log.add("stopped");
  let shown; const open = obsidian.Modal.prototype.open;
  obsidian.Modal.prototype.open = function() { shown = this; this.contentEl = doc.createElement("div"); this.onOpen(); };
  p.showLog();
  const lines = shown.contentEl.querySelector("pre").textContent.split("\n"); assert(lines[0].includes("Остановлено"), lines[0]);
  const buttons = () => [...shown.contentEl.querySelectorAll("button")];
  assert.deepStrictEqual(buttons().map((b) => b.textContent), ["Закрыть", "Скопировать", "Очистить"]);
  buttons()[2].click(); await settle(); assert(p.log.entries.length, "asks before clearing"); buttons()[2].click(); await settle(); assert.strictEqual(p.log.entries.length, 0);
  obsidian.Modal.prototype.open = open;
  // collapsed groups are remembered
  const d = el.querySelector("details"); d.open = false; d.dispatchEvent(new dom.window.Event("toggle")); await settle(); assert.deepStrictEqual(p.settings.collapsedGroups, ["general"]);
  tab.display(); assert.strictEqual(el.querySelector("details").open, false);
  // only the chosen cloud is shown, also after reopening and searching; a cancelled or failed switch keeps it
  for (const cloud of ["webdav", "yandex"]) {
    await find("cloud").fire(cloud); await settle(); tab.display();
    for (const q of ["", p.t("connect").toLowerCase()]) { tab.vsFilter(q); assert.strictEqual(el.textContent.includes(p.t("yandex")) && el.textContent.includes(p.t("folderMode")) && !el.textContent.includes(p.t("davUrl")), cloud === "yandex", cloud); }
    tab.vsFilter(""); assert.strictEqual(el.textContent.includes(p.t("davUrl")), cloud === "webdav");
  }
  await find("cloud").fire("dropbox"); await settle(); tab.display();
  assert(el.textContent.includes(p.t("dropboxDesc")) && !el.textContent.includes(p.t("davUrl")) && !el.textContent.includes(p.t("yandex")));
  p.settings.dropbox.folder = "Notes"; tab.display(); assert(el.textContent.includes(p.t("connectFirst")), "folder is off until connected"); assert(find("chooseFolder", "text").disabled); assert(find("chooseFolder", "button").disabled);
  app.secretStorage.getSecret = (k) => k.endsWith("-dropbox") ? JSON.stringify({ accessToken: "t" }) : null; tab.display(); assert(el.textContent.includes("/Notes")); assert(!find("chooseFolder", "text").disabled); app.secretStorage.getSecret = () => null;
  // order: cloud list, connection, folder, encryption
  const names = [...el.querySelectorAll("details[data-id=cloud] .setting-item")].map((x) => x.firstChild.textContent); const at = ["cloud", "chooseFolder", "encryption"].map((k) => names.indexOf(p.t(k))); assert(at[0] >= 0 && at[0] + 1 < at[1] && at[1] < at[2], names.join("|"));
  await find("cloud").fire("yandex"); await settle(); tab.display(); assert(!el.textContent.includes(p.t("dropboxDesc")));
  await find("cloud").fire("dropbox"); await settle(); tab.display();
  assert(el.textContent.includes(p.t("ownHistoryDesc")) && el.textContent.includes(p.t("limit_dropbox")) && !el.textContent.includes(p.t("cloudCopyList")));
  assert(find("cloudCopies", "toggle").disabled);
  await find("cloud").fire("yandex"); await settle(); tab.display(); assert(el.textContent.includes(p.t("limit_yandex")) && !el.textContent.includes(p.t("ownHistoryDesc")));
  // only files over a size limit are listed
  const saved = app.vault.adapter, sizes = { "big.bin": 60, "small.md": 1, "huge.bin": 200, "Thumbs.db": 500 };
  app.vault.adapter = { list: async () => ({ files: Object.keys(sizes), folders: [] }), stat: async (f) => ({ type: "file", mtime: 1, size: sizes[f] * 1048576 }), exists: async () => true };
  p.settings.exclude = ["Thumbs.db"]; p.settings.maxFileMB = 50; const listed = await p.skippedFiles(); assert.deepStrictEqual(listed.map((f) => f.path), ["huge.bin", "big.bin"]);
  p.settings.maxFileMB = 0; assert.strictEqual(await p.skippedText(), p.t("noSkipped")); p.settings.cloud = "dropbox"; assert.deepStrictEqual((await p.skippedFiles()).map((f) => f.reason), ["over_cloud"]); p.settings.cloud = "yandex";
  app.vault.adapter = saved;
  // opening the settings never reads the vault or the network, whatever the cloud
  const kept = app.vault.adapter; let touched = 0;
  app.vault.adapter = new Proxy({}, { get: () => async () => { touched++; return { files: [], folders: [] }; } });
  for (const cloud of ["yandex", "webdav", "dropbox", "yandex"]) { await find("cloud").fire(cloud); await settle(); touched = 0; tab.display(); await settle(); assert.strictEqual(touched, 0, "no file access on open: " + cloud); }
  app.vault.adapter = kept;
  // upload in parts: off by default, only for the chosen cloud, usable only where it works
  p.settings.chunked = {};
  for (const [cloud, state] of [["yandex", false], ["webdav", true], ["dropbox", false]]) {
    await find("cloud").fire(cloud); await settle(); tab.display();
    assert.strictEqual(!!find("chunked", "toggle").disabled, state, cloud); assert(el.textContent.includes(p.t(cloud === "webdav" ? "chunked_none" : "chunked_" + cloud)));
    // one folder row, one copy button, "Disk" only for Yandex
    assert.strictEqual([...el.querySelectorAll(".setting-item")].filter((x) => x.firstChild.textContent === p.t("chooseFolder")).length, 1);
    assert(el.textContent.includes(p.t("copyMerge")) && !el.textContent.includes(p.t("copyDown")));
    if (cloud !== "yandex") assert(!/Диск/.test(el.textContent.replace(p.t("limit_" + cloud), "")) || console.log(el.textContent.match(/.{60}Диск.{30}/g)), cloud);
  }
  await find("chunked", "toggle").fire(true); await settle(); assert.strictEqual(p.settings.chunked.dropbox, true); assert.strictEqual(p.cloud.maxUpload(p.settings), 0);
  await find("cloud").fire("yandex"); await settle(); tab.display();
  const real = p.switchCloud; p.switchCloud = async () => { throw new Error("Sync failed"); }; notices.length = 0; tab.display(); await find("cloud").fire("webdav"); await settle(); p.switchCloud = real;
  assert.strictEqual(p.settings.cloud, "yandex"); assert(notices[0].includes("Ошибка"), notices.join());
  // settings file: no secrets, preview of changes, invalid values ignored
  const vault = new Map(); app.vault.adapter = { exists: async (k) => vault.has(k), read: async (k) => { if (!vault.has(k)) throw new Error("missing"); return vault.get(k); }, write: async (k, v) => vault.set(k, v) };
  tab.display(); assert(find("portable") && el.textContent.includes("в корень хранилища"));
  let exported; const openWas = obsidian.Modal.prototype.open; obsidian.Modal.prototype.open = function() { exported = this; this.contentEl = doc.createElement("div"); this.onOpen?.(); };
  await p.exportToFile(); obsidian.Modal.prototype.open = openWas;
  assert(exported.contentEl.textContent.includes("vaultsync-settings.json")); assert.deepStrictEqual([...exported.contentEl.querySelectorAll("button")].map((b) => b.textContent), ["Скопировать путь", "Закрыть"]); const file = vault.get("vaultsync-settings.json");
  assert(file.includes('"massDeleteCount": 25') && !/secretId|connectionId|token|password|"state"/.test(file));
  const data = JSON.parse(file); data.settings.massDeleteCount = 40; data.settings.massDeletePercent = -1; data.settings.secretId = "evil";
  await p.importFromFile(JSON.stringify(data)); await settle(); assert.strictEqual(p.settings.massDeleteCount, 40); assert.strictEqual(p.settings.massDeletePercent, 20); assert.notStrictEqual(p.settings.secretId, "evil");
  await p.importFromFile(); await settle(); assert.strictEqual(p.settings.massDeleteCount, 25, "from the vault file");
  notices.length = 0; await p.importFromFile("junk"); assert(notices[0].includes("настроек VaultSync"));
  const { shouldSyncPath } = await import("../src/syncPaths.js").catch(() => ({}));
  if (shouldSyncPath) assert(!shouldSyncPath("vaultsync-settings.json"));
  // delays around minimizing
  const timers = []; window.setTimeout = (f, ms) => (timers.push({ f, ms, live: true }), timers.length); window.clearTimeout = (id) => { if (id) timers[id - 1].live = false; };
  let resumed = 0, flushed = 0; p.resume = async () => resumed++; p.flush = async () => flushed++; p.holdUntil = 0;
  p.settings.flushOnHide = false; p.settings.minAway = 30; p.settings.resumeDelay = 5;
  p.onHidden(); p.onShown(); assert.strictEqual(timers.length, 0, "short absence skipped"); assert.strictEqual(resumed, 0);
  p.onHidden(); p.hiddenAt -= 31e3; p.onShown(); assert.strictEqual(timers.at(-1).ms, 5000); assert(p.holdUntil > Date.now());
  p.onHidden(); assert.strictEqual(timers.at(-1).live, false, "minimizing again cancels");
  p.hiddenAt -= 31e3; p.settings.resumeDelay = 0; p.onShown(); assert.strictEqual(resumed, 1);
  p.settings.flushOnHide = true; p.settings.flushDelay = 0; p.onHidden(); assert.strictEqual(flushed, 1);
  p.settings.flushDelay = 3; p.onHidden(); assert.strictEqual(timers.at(-1).ms, 3000); p.onShown(); assert.strictEqual(timers.filter((x) => x.live && x.ms === 3000).length, 0);
  tab.display(); assert(el.textContent.includes(p.t("flushDelay")) && el.textContent.includes(p.t("minAway")));
  // interval profiles: descriptions, reset, own profile, transfer
  obsidian.Modal.prototype.open = function() { const box = this.contentEl = doc.createElement("div"); const me = this;
    queueMicrotask(() => { const input = box.querySelector("input"); if (input) { input.value = "Дача"; box.querySelector("button").click(); } else me.finish?.(true); }); };
  p.scheduler.configure = () => {}; p.settings.schedule.profile = "automatic"; delete p.settings.schedule.custom; tab.display();
  const button = (label) => [...controls].reverse().find((c) => c.kind === "button" && c.label === p.t(label));
  assert(el.textContent.includes("около 96 проверок") && el.textContent.includes("запросов"));
  await type("cloudPoll", "9"); await button("resetDefault").click(); await settle(); assert.strictEqual(p.settings.schedule.pollIntervalMs, 300000);
  await type("cloudPoll", "20"); await button("createProfile").click(); await settle();
  assert.strictEqual(p.settings.profiles[0].name, "Дача"); assert.strictEqual(p.settings.schedule.custom, p.settings.profiles[0].id);
  await type("cloudPoll", "45"); assert.strictEqual(p.settings.profiles[0].values.pollIntervalMs, 2700000);
  await find("profile").fire("economy"); await settle(); assert.strictEqual(p.settings.schedule.pollIntervalMs, 1800000);
  await find("profile").fire("custom:" + p.settings.profiles[0].id); await settle(); assert.strictEqual(p.settings.schedule.pollIntervalMs, 2700000);
  await button("resetDefault").click(); await settle(); assert.strictEqual(p.settings.schedule.pollIntervalMs, 1200000, "back to the values it was created with");
  await button("rename").click(); await settle();
  await p.exportToFile(); const moved = JSON.parse(vault.get("vaultsync-settings.json")); assert.strictEqual(moved.settings.profiles[0].name, "Дача");
  await button("delete").click(); await settle(); assert.strictEqual(p.settings.profiles.length, 0); assert.strictEqual(p.settings.schedule.profile, "automatic");
  await p.importFromFile(JSON.stringify(moved)); await settle(); assert.strictEqual(p.settings.profiles.length, 1); assert.strictEqual(p.settings.schedule.custom, p.settings.profiles[0].id);
  const lifted = async (value) => { const x = new Plugin({ ...app, data: { secretId: "vaultsync-0123456789abcdef", ...value !== void 0 && { maxFileMB: value } } }); await x.onload(); return x.settings.maxFileMB; };
  assert.strictEqual(await lifted(void 0), 0); assert.strictEqual(await lifted(50), 0); assert.strictEqual(await lifted(20), 20);
  console.log("settings tab checks passed");
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
