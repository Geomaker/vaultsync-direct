/* Dropbox: everything the plugin needs to know about this cloud. */
import * as obsidian from "obsidian";
import { DropboxStore, DROPBOX_CAPABILITIES } from "../fsDropbox.js";
import { parseCloudFolder } from "../folderSettings.js";
import { yandexRequest as oauthRequest, dropboxTransport } from "../transport.js";
import { createAuthorization, exchangeCode, refreshTokens } from "../oauth.js";
/* The app key is public: sign-in uses PKCE and no secret. */
const PROVIDER = {
  name: "Dropbox",
  clientId: "u9vc7ok7ait87bm",
  authorizeUrl: "https://www.dropbox.com/oauth2/authorize",
  tokenUrl: "https://api.dropboxapi.com/oauth2/token"
};
const secretKey = (s) => s.secretId + "-dropbox";
function readTokens(p) {
  try {
    return JSON.parse(p.app.secretStorage.getSecret(secretKey(p.settings)) || "") || null;
  } catch {
    return null;
  }
}
const writeTokens = (p, tokens) => p.app.secretStorage.setSecret(secretKey(p.settings), tokens ? JSON.stringify(tokens) : "");
function render(tab, el) {
  const p = tab.plugin, t = p.t;
  new obsidian.Setting(el).setName("Dropbox").setDesc(t("dropboxDesc")).addButton((b) => b.setButtonText(t("connect")).onClick(() => dropbox.connect(p))).addButton((b) => b.setButtonText(t("disconnect")).onClick(() => dropbox.disconnect(p)));
}
const dropbox = {
  id: "dropbox",
  title: "Dropbox",
  parts: "ready",
  displayPath: (s) => "/" + s.dropbox.folder,
  createFolder: (p, rel) => dropbox.createStore(p, rel, /* @__PURE__ */ new Set()).ensureRoot(),
  test: false,
  ownHistory: true,
  async browse(p, rel) {
    const items = await dropbox.createStore(p, rel, /* @__PURE__ */ new Set()).listFolder("", true);
    return { folders: items.filter((i) => i.type === "dir").map((i) => i.name), files: items.filter((i) => i.type !== "dir").length };
  },
  maxUpload: (s) => s.chunked?.dropbox ? 0 : 150 * 1024 * 1024,
  minPollMs: DROPBOX_CAPABILITIES.minPollMs,
  contentSha256: false,
  copies: false,
  requests: { parallel: 4, turns: 3, single: 1 },
  permanentDelete: false,
  getFolder: (s) => s.dropbox.folder,
  setFolder: (s, value) => s.dropbox.folder = value,
  folderValid: (s) => !!s.dropbox.folder && parseCloudFolder(s.dropbox.folder, "disk") === s.dropbox.folder,
  root: (s, folder) => folder,
  identity: () => "",
  confirmEncryptionTarget: () => true,
  isConnected: (p) => !!readTokens(p),
  createStore(p, root, folders) {
    if (!this.isConnected(p)) throw new Error("Connect Dropbox first.");
    return new DropboxStore(p.limiter.wrap(dropboxTransport), () => this.token(p), root, folders, p.settings.chunked?.dropbox ? p.uploadSessions("dropbox|" + p.settings.connectionId + "|" + root) : null);
  },
  async connect(p) {
    const generation = ++p.authGeneration;
    try {
      const result = await createAuthorization(PROVIDER, "obsidian://vaultsync-direct-auth", { token_access_type: "offline" });
      if (generation !== p.authGeneration) return;
      p.attempt = { ...result.attempt, cloud: "dropbox" };
      window.open(result.url);
    } catch {
      new obsidian.Notice(p.t("authConfigDropbox"));
    }
  },
  async finishAuth(p, attempt, code, state) {
    const generation = p.authGeneration;
    try {
      const tokens = await exchangeCode(oauthRequest, PROVIDER, attempt, code ?? "", state ?? "");
      if (generation !== p.authGeneration) return;
      writeTokens(p, tokens);
      await p.connected();
      new obsidian.Notice(p.t("dropboxConnected"));
      p.settingsTab?.display();
      void p.firstSetup();
    } catch (error) {
      p.log?.add("error", { path: "", message: error.message });
      void p.log?.save();
      new obsidian.Notice(p.t("authFailedDropbox"));
    }
  },
  async token(p) {
    const generation = p.authGeneration;
    let tokens = readTokens(p);
    if (!tokens) throw new Error("Connect Dropbox first.");
    if (tokens.expiresAt < Date.now() + 6e4) {
      if (!tokens.refreshToken) throw new Error("Reconnect Dropbox.");
      /* Parallel requests share one refresh. */
      p.dropboxRefresh || (p.dropboxRefresh = refreshTokens(oauthRequest, PROVIDER, tokens.refreshToken).finally(() => p.dropboxRefresh = null));
      tokens = await p.dropboxRefresh;
      if (generation !== p.authGeneration) throw new Error("Dropbox connection changed.");
      writeTokens(p, tokens);
    }
    return tokens.accessToken;
  },
  disconnect(p) {
    p.authGeneration++;
    p.attempt = void 0;
    writeTokens(p, null);
    p.setStatus("notConnected");
  },
  render,
  portable: (s) => ({ dropbox: { folder: s.dropbox.folder } }),
  parsePortable: (from) => typeof from.dropbox?.folder === "string" ? { dropbox: { folder: from.dropbox.folder } } : {},
  applyPortable(s, incoming) {
    if (incoming.dropbox) s.dropbox = { ...incoming.dropbox };
  }
};
export { dropbox };
