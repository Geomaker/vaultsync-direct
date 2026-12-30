/* WebDAV: everything the plugin needs to know about this cloud. */
import * as obsidian from "obsidian";
import { WebdavStore } from "../fsWebdav.js";
import { parseCloudFolder } from "../folderSettings.js";
import { webdavTransport } from "../transport.js";
import { translateError } from "../errors.js";
const secretKey = (s) => s.secretId + "-webdav";
const password = (p) => p.app.secretStorage.getSecret(secretKey(p.settings)) || "";
const config = (p) => ({ url: p.settings.webdav.url, username: p.settings.webdav.username, password: password(p) });
function render(tab, el) {
  const p = tab.plugin, t = p.t, w = p.settings.webdav;
  let password = "";
  const changed = async () => {
    if (!w.probe) return p.persist();
    w.probe = null;
    if (p.settings.syncEnabled) await p.setSyncEnabled(false);
    await p.resetHistory();
  };
  for (const [key, label] of [["url", "davUrl"], ["username", "davUser"]]) {
    tab.vsField(new obsidian.Setting(el).setName(t(label)), w[key], async (raw) => {
      const v = raw.trim();
      if (key === "url" && v && !/^https:\/\//i.test(v)) return "davHttps";
      if (v === w[key]) return;
      w[key] = v;
      await changed();
    });
  }
  new obsidian.Setting(el).setName(t("davPassword")).setDesc(t("davPasswordDesc")).addText((input) => {
    input.inputEl.type = "password";
    input.onChange((v) => password = v);
  });
  new obsidian.Setting(el).setName(t("davCheck")).setDesc(t("davDelete")).addButton((b) => b.setButtonText(t("connect")).onClick(() => p.connectWebdav(password))).addButton((b) => b.setButtonText(t("disconnect")).onClick(async () => {
    p.app.secretStorage.setSecret(p.settings.secretId + "-webdav", "");
    await changed();
    p.setStatus("notConnected");
  }));
}
const webdav = {
  id: "webdav",
  title: "WebDAV",
  parts: "none",
  displayPath: (s) => s.webdav.url.replace(/\/+$/, "") + "/" + s.webdav.folder,
  createFolder: (p, rel) => webdav.createStore(p, rel, /* @__PURE__ */ new Set()).ensureRoot(),
  test: false,
  async browse(p, rel) {
    const items = await webdav.createStore(p, rel, /* @__PURE__ */ new Set()).listFolder("", true);
    return { folders: items.filter((i) => i.type === "dir").map((i) => i.name), files: items.filter((i) => i.type !== "dir").length };
  },
  maxUpload: () => 0,
  minPollMs: 6e4,
  contentSha256: false,
  copies: false,
  requests: { parallel: 4, turns: 3, single: 1 },
  permanentDelete: true,
  getFolder: (s) => s.webdav.folder,
  setFolder: (s, value) => s.webdav.folder = value,
  folderValid: (s) => !!s.webdav.folder && parseCloudFolder(s.webdav.folder, "disk") === s.webdav.folder,
  root: (s, folder) => folder,
  /* Part of the cache key: another server or account never reuses saved state. */
  identity: (s) => "|" + s.webdav.url + "|" + s.webdav.username,
  confirmEncryptionTarget: () => true,
  isConnected(p) {
    const w = p.settings.webdav;
    return !!(w?.probe && w.url && w.username && password(p));
  },
  createStore(p, root, folders) {
    if (!this.isConnected(p)) throw new Error("Connect WebDAV first.");
    return new WebdavStore(p.limiter.wrap(webdavTransport), config(p), root, p.settings.webdav.probe, folders);
  },
  async connect(p, newPassword) {
    const w = p.settings.webdav;
    try {
      if (newPassword) p.app.secretStorage.setSecret(secretKey(p.settings), newPassword);
      p.setLimit();
      w.probe = await new WebdavStore(p.limiter.wrap(webdavTransport), config(p), w.folder).probe();
      await p.connected();
      new obsidian.Notice(p.t(w.probe.conditional ? "webdavOk" : "webdavBasic"));
      void p.firstSetup();
    } catch (error) {
      w.probe = null;
      p.log.add("error", { path: "", message: error.message });
      await p.log.save();
      new obsidian.Notice(translateError(p.locale, error.message));
    }
  },
  render,
  portable: (s) => ({ webdav: { url: s.webdav.url, username: s.webdav.username, folder: s.webdav.folder } }),
  parsePortable(from) {
    const w = from.webdav;
    const ok = w && ["url", "username", "folder"].every((k) => typeof w[k] === "string") && (!w.url || /^https:\/\//i.test(w.url));
    return ok ? { webdav: { url: w.url, username: w.username, folder: w.folder } } : {};
  },
  applyPortable(s, incoming) {
    if (!incoming.webdav) return;
    const same = incoming.webdav.url === s.webdav.url && incoming.webdav.username === s.webdav.username;
    s.webdav = { ...incoming.webdav, probe: same ? s.webdav.probe : null };
  }
};
export { webdav };
