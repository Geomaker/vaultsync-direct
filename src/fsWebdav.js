/* WebDAV store implementing the common contract (see storage.js). */
import { JOURNAL_DIR } from "./fsJournal.js";
import { mapLimit } from "./pool.js";
import { safePath } from "./fsYandex.js";
const PROPS = '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getetag/><d:getcontentlength/><d:getlastmodified/></d:prop></d:propfind>';
const etagOf = (value) => value ? String(value).trim().replace(/^W\//, "").replace(/^"|"$/g, "") : null;
const encodePath = (path) => path.split("/").map(encodeURIComponent).join("/");
const decode = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};
function parseMultistatus(text) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  const all = (node, name) => Array.from(node.getElementsByTagNameNS("DAV:", name));
  if (!all(doc, "multistatus").length) throw new Error("Invalid WebDAV response.");
  return all(doc, "response").map((response) => {
    const first = (name) => all(response, name)[0]?.textContent?.trim() || "";
    const href = first("href");
    const path = decode(href.replace(/^https?:\/\/[^/]+/i, "")).replace(/\/+$/, "");
    const size = Number(first("getcontentlength")) || 0;
    const modified = first("getlastmodified");
    const etag = etagOf(first("getetag"));
    const dir = all(response, "collection").length > 0;
    return { path, dir, size, etag, modified: Date.parse(modified) || 0, revision: dir ? null : etag || Date.parse(modified) + "-" + size };
  });
}
class WebdavStore {
  /** config: {url, username, password}; probe: result of WebdavStore.probe(). */
  constructor(transport, config, root, probe = {}, knownFolders = /* @__PURE__ */ new Set()) {
    if (!/^https:\/\//i.test(config.url)) throw new Error("WebDAV address must use HTTPS.");
    this.transport = transport;
    this.config = config;
    this.base = config.url.replace(/\/+$/, "");
    this.basePath = decode(this.base.replace(/^https:\/\/[^/]+/i, ""));
    this.root = root.replace(/^\/+|\/+$/g, "");
    if (this.root) safePath(this.root);
    this.knownFolders = knownFolders;
    this.folderTail = Promise.resolve();
    this.capabilities = { id: "webdav", move: !!probe.move, folders: true, hash: null, conditionalWrite: !!probe.conditional, mtime: !!probe.mtime, minPollMs: 6e4, maxConcurrency: 8 };
  }
  full(path) {
    if (path) safePath(path);
    return [this.root, path].filter(Boolean).join("/");
  }
  url(full, dir) {
    return this.base + (full ? "/" + encodePath(full) : "") + (dir ? "/" : "");
  }
  async request(method, full, { headers = {}, body, ok = [], dir } = {}) {
    const bytes = new TextEncoder().encode(this.config.username + ":" + this.config.password);
    let response;
    try {
      response = await this.transport({ url: this.url(full, dir), method, body, headers: { Authorization: "Basic " + btoa(String.fromCharCode(...bytes)), ...headers } });
    } catch {
      throw new Error("WebDAV network request failed.");
    }
    if ((response.status < 200 || response.status >= 300) && !ok.includes(response.status))
      throw new Error("WebDAV request failed (HTTP " + response.status + ").");
    return response;
  }
  async propfind(full, depth, dir) {
    const response = await this.request("PROPFIND", full, { headers: { Depth: depth, "Content-Type": "application/xml" }, body: PROPS, ok: [404], dir });
    if (response.status === 404) return null;
    if (response.status !== 207) throw new Error("Invalid WebDAV response.");
    return parseMultistatus(response.text ?? new TextDecoder().decode(response.body));
  }
  async stat(path) {
    const item = (await this.propfind(this.full(path), "0"))?.[0];
    return item && !item.dir ? { path, revision: item.revision, size: item.size } : null;
  }
  async listFolder(folder, allow404 = false) {
    const full = this.full(folder);
    const items = await this.propfind(full, "1", true);
    if (items === null) {
      if (allow404) return [];
      throw new Error("WebDAV request failed (HTTP 404).");
    }
    const self = [this.basePath, full].filter(Boolean).join("/").replace(/^\/?/, "/").replace(/\/+$/, "");
    return items.filter((i) => i.path !== self && i.path.startsWith(self.replace(/\/$/, "") + "/")).map((i) => ({ name: i.path.slice(self.replace(/\/$/, "").length + 1), type: i.dir ? "dir" : "file", size: i.size, revision: i.revision }));
  }
  async list() {
    const entries = [];
    let level = [""];
    while (level.length) {
      const next = [];
      this.walk?.(0, level.length);
      await mapLimit(level, 8, async (folder) => {
        this.walk?.(0);
        for (const item of await this.listFolder(folder)) {
          const path = folder ? folder + "/" + item.name : item.name;
          if (path === JOURNAL_DIR) continue;
          safePath(path);
          if (item.type === "dir") {
            next.push(path);
            this.knownFolders.add(this.full(path));
          } else {
            entries.push({ path, revision: item.revision, size: item.size });
            this.walk?.(1);
          }
        }
      });
      level = next;
    }
    return entries;
  }
  async mkcol(full) {
    await this.request("MKCOL", full, { ok: [405], dir: true });
    this.knownFolders.add(full);
  }
  async ensureRoot() {
    const parts = this.root.split("/").filter(Boolean);
    for (let i = 1; i <= parts.length; i++) {
      const full = parts.slice(0, i).join("/");
      if (!this.knownFolders.has(full) && !await this.propfind(full, "0", true)) await this.mkcol(full);
    }
  }
  ensureParents(path) {
    const operation = this.folderTail.then(async () => {
      const parts = path.split("/");
      for (let i = 1; i < parts.length; i++) {
        const full = this.full(parts.slice(0, i).join("/"));
        if (!this.knownFolders.has(full)) await this.mkcol(full);
      }
    });
    this.folderTail = operation.catch(() => void 0);
    return operation;
  }
  async withParents(path, operation) {
    await this.ensureParents(path);
    try {
      return await operation();
    } catch (error) {
      if (!/HTTP (409|404)\)/.test(error?.message)) throw error;
      const parts = path.split("/");
      parts.slice(1).forEach((_, i) => this.knownFolders.delete(this.full(parts.slice(0, i + 1).join("/"))));
      await this.ensureParents(path);
      return operation();
    }
  }
  async guard(path, expected) {
    if (((await this.stat(path))?.revision ?? null) !== expected) throw new Error("Remote file changed.");
  }
  /** Header for an atomic operation, or a separate check when the server has none. */
  async condition(path, expected) {
    if (this.capabilities.conditionalWrite) {
      if (expected === null) return { "If-None-Match": "*" };
      if (!/^\d+-\d+$/.test(expected)) return { "If-Match": '"' + expected + '"' };
    }
    if (!this.trusted) await this.guard(path, expected);
    return {};
  }
  async send(path, data, headers) {
    const response = await this.request("PUT", this.full(path), { headers: { "Content-Type": "application/octet-stream", ...headers }, body: new Uint8Array(data).buffer, ok: [412] });
    if (response.status === 412) throw new Error("Remote file changed.");
    return etagOf(response.headers?.etag);
  }
  async editTime(path) {
    const item = (await this.propfind(this.full(path), "0"))?.[0];
    return item ? { time: item.modified, reliable: this.capabilities.mtime } : null;
  }
  async write(path, data, expected, meta) {
    safePath(path);
    return this.withParents(path, async () => {
      const headers = await this.condition(path, expected);
      if (meta?.mtime && this.capabilities.mtime) headers["X-OC-Mtime"] = String(Math.floor(meta.mtime / 1e3));
      const etag = await this.send(path, data, headers);
      if (etag && this.capabilities.conditionalWrite) return { path, revision: etag, size: data.length };
      const entry = await this.stat(path);
      if (!entry || entry.size !== data.length) throw new Error("WebDAV upload could not be verified.");
      return entry;
    });
  }
  async put(path, data) {
    return this.withParents(path, async () => await this.send(path, data, {}) || (await this.stat(path))?.revision);
  }
  async download(path) {
    const response = await this.request("GET", this.full(path));
    return new Uint8Array(response.body);
  }
  async read(path, expected) {
    const response = await this.request("GET", this.full(path));
    if (etagOf(response.headers?.etag) !== expected) await this.guard(path, expected);
    return new Uint8Array(response.body);
  }
  async remove(path) {
    await this.request("DELETE", this.full(path), { ok: [404] });
  }
  async trash(path, expected) {
    const headers = await this.condition(path, expected);
    const response = await this.request("DELETE", this.full(path), { headers, ok: [412] });
    if (response.status === 412) throw new Error("Remote file changed.");
  }
  async move(from, to, expected) {
    if (!this.trusted) await this.guard(from, expected);
    await this.withParents(to, () => this.request("MOVE", this.full(from), { headers: { Destination: this.url(this.full(to)), Overwrite: "F" } }));
    const entry = await this.stat(to);
    if (!entry) throw new Error("WebDAV upload could not be verified.");
    return entry;
  }
  /** Find out what the server really honours, using throwaway files in the root. */
  async probe() {
    await this.ensureRoot();
    const name = ".vaultsync-probe-" + Math.random().toString(16).slice(2, 10);
    const moved = name + "-moved", data = new Uint8Array([1]);
    const status = async (method, path, headers, body) => (await this.request(method, this.full(path), { headers, body, ok: [404, 405, 412, 501] })).status;
    const result = { conditional: false, move: false, mtime: false };
    try {
      const etag = await this.send(name, data, {});
      const entry = await this.stat(name);
      if (!entry) throw new Error("WebDAV upload could not be verified.");
      if (etag && etag === entry.revision) {
        const refused = [
          await status("PUT", name, { "If-None-Match": "*" }, data.buffer),
          await status("PUT", name, { "If-Match": '"bogus"' }, data.buffer),
          await status("DELETE", name, { "If-Match": '"bogus"' })
        ];
        result.conditional = refused.every((s) => s === 412);
        if (!result.conditional) await this.send(name, data, {});
      }
      await this.send(name, data, { "X-OC-Mtime": "1000000000" });
      const dated = (await this.propfind(this.full(name), "0"))?.[0];
      result.mtime = !!dated && Math.abs(dated.modified - 1e12) < 2e3;
      const code = await status("MOVE", name, { Destination: this.url(this.full(moved)), Overwrite: "F" });
      result.move = code === 201 || code === 204;
    } finally {
      await this.remove(name).catch(() => void 0);
      await this.remove(moved).catch(() => void 0);
    }
    return result;
  }
}
export { WebdavStore, parseMultistatus, etagOf };
