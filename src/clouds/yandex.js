/* Yandex Disk: everything the plugin needs to know about this cloud. */
import * as obsidian from "obsidian";
import { YandexStore, YANDEX_CAPABILITIES } from "../fsYandex.js";
import { cloudRoot, parseCloudFolder } from "../folderSettings.js";
import { yandexRequest, yandexDiskTransport } from "../transport.js";
import { createAuthorization, exchangeCode, refreshTokens } from "../oauth.js";
import { ConfirmModal } from "../modals.js";
const PROVIDER = {
  name: "Yandex",
  clientId: "507f420ad1994bb38c2fafa66c5cecac",
  authorizeUrl: "https://oauth.yandex.ru/authorize",
  tokenUrl: "https://oauth.yandex.ru/token"
};
const scope = (mode) => mode === "disk" ? "cloud_api:disk.read cloud_api:disk.write" : "cloud_api:disk.app_folder";
function render(tab, el) {
  const p = tab.plugin, t = p.t;
  new obsidian.Setting(el).setName(t("yandex")).addButton((b) => b.setButtonText(t("connect")).onClick(() => p.connect())).addButton((b) => b.setButtonText(t("disconnect")).onClick(() => p.disconnect()));
  /* Access rights, not a folder: changing them requires signing in again. */
  new obsidian.Setting(el).setName(t("folderMode")).setDesc(t("modeDesc")).addDropdown((d) => d.addOptions({ app: t("appFolder"), disk: t("diskFolder") }).setValue(p.settings.folderMode).onChange(async (mode) => {
    if (mode !== p.settings.folderMode && await new ConfirmModal(p.app, p.t).ask(t("changeMode"))) {
      if (p.settings.syncEnabled) await p.setSyncEnabled(false);
      p.disconnect();
      p.settings.folderMode = mode;
      p.settings.encrypted = false;
      await p.resetHistory();
    }
    tab.display();
  }));
}
const yandex = {
  id: "yandex",
  title: "Yandex Disk",
  parts: "ready",
  displayPath: (s) => (s.folderMode === "disk" ? "disk:/" : "app:/") + s.folder,
  createFolder: (p, rel) => yandex.createStore(p, cloudRoot(p.settings.folderMode, rel), /* @__PURE__ */ new Set()).ensureRoot(),

  test: false,
  /* Depends on the plan, so it is explained but not enforced. */
  maxUpload: () => 0,
  /** Folders and file count at a path relative to the allowed root. */
  async browse(p, rel) {
    const store = yandex.createStore(p, "app:/x", /* @__PURE__ */ new Set());
    const path = (p.settings.folderMode === "app" ? "app:/" : "disk:/") + rel;
    const folders = [];
    let files = 0, offset = 0, total = 0;
    do {
      const page = await store.api("GET", "", { path, limit: "1000", offset: String(offset), fields: "type,_embedded.total,_embedded.items.name,_embedded.items.type" }, true);
      if (!page?._embedded) break;
      total = page._embedded.total;
      for (const item of page._embedded.items) item.type === "dir" ? folders.push(item.name) : files++;
      offset += page._embedded.items.length;
    } while (offset < total && offset > 0);
    return { folders, files };
  },
  minPollMs: YANDEX_CAPABILITIES.minPollMs,
  contentSha256: true,
  copies: true,
  /* Requests to send one edited note in each work mode. */
  requests: { parallel: 9, turns: 6, single: 3 },
  permanentDelete: false,
  getFolder: (s) => s.folder,
  setFolder: (s, value) => s.folder = value,
  folderValid: (s) => !!s.folder && parseCloudFolder(s.folder, s.folderMode) === s.folder,
  root: (s, folder) => cloudRoot(s.folderMode, folder),
  identity: () => "",
  confirmEncryptionTarget: (s) => s.folderMode === "disk",
  isConnected: (p) => !!p.getSecret(),
  createStore: (p, root, folders) => {
    const store = new YandexStore(p.limiter.wrap(yandexDiskTransport), () => p.token(), root, folders);
    if (p.settings.chunked?.yandex) store.parts = p.uploadSessions("yandex|" + p.settings.connectionId + "|" + root);
    return store;
  },
  async connect(p) {
    const generation = ++p.authGeneration;
    try {
      const result = await createAuthorization(PROVIDER, "obsidian://vaultsync-direct-auth", { scope: scope(p.settings.folderMode) });
      if (generation !== p.authGeneration) return;
      p.attempt = { ...result.attempt, cloud: "yandex" };
      window.open(result.url);
    } catch {
      new obsidian.Notice(p.t("authConfig"));
    }
  },
  async finishAuth(p, attempt, code, state) {
    const generation = p.authGeneration;
    try {
      const tokens = await exchangeCode(yandexRequest, PROVIDER, attempt, code ?? "", state ?? "");
      if (generation !== p.authGeneration) return;
      p.putSecret(tokens);
      await p.connected();
      new obsidian.Notice(p.t("authConnected"));
      p.settingsTab?.display();
      void p.firstSetup();
    } catch {
      new obsidian.Notice(p.t("authFailed"));
    }
  },
  async token(p) {
    const generation = p.authGeneration;
    let tokens = p.getSecret();
    if (!tokens) throw new Error("Connect Yandex Disk first.");
    if (tokens.expiresAt < Date.now() + 6e4) {
      if (!tokens.refreshToken) throw new Error("Reconnect Yandex Disk.");
      tokens = await refreshTokens(yandexRequest, PROVIDER, tokens.refreshToken);
      if (generation !== p.authGeneration) throw new Error("Yandex connection changed.");
      p.putSecret(tokens);
    }
    return tokens.accessToken;
  },
  disconnect(p) {
    p.authGeneration++;
    p.attempt = void 0;
    p.app.secretStorage.setSecret(p.settings.secretId, "");
    p.setStatus("notConnected");
  },
  render,
  portable: (s) => ({ folder: s.folder, folderMode: s.folderMode }),
  parsePortable(from) {
    const out = {};
    if (typeof from.folder === "string") out.folder = from.folder;
    if (["app", "disk"].includes(from.folderMode)) out.folderMode = from.folderMode;
    return out;
  },
  applyPortable(s, incoming) {
    if (incoming.folder !== void 0) s.folder = incoming.folder;
    if (incoming.folderMode !== void 0) s.folderMode = incoming.folderMode;
  }
};
export { yandex };
