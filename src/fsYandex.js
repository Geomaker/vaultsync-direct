import { matchesSha256 } from "./sync.js";
import { mapLimit } from "./pool.js";
import { JOURNAL_DIR } from "./fsJournal.js";
import { VERSIONS_DIR, versionPath } from "./cloudCopies.js";
const YANDEX_CAPABILITIES = { id: "yandex", move: true, folderOps: true, copies: true, folders: true, hash: "sha256", conditionalWrite: false, minPollMs: 6e4, maxConcurrency: 8 };
var endpoint = "https://cloud-api.yandex.net/v1/disk/resources";
function safePath(path) {
  if (!path || path.includes("\\") || path.includes("\0") || path.split("/").some((p) => !p || p === "." || p === ".."))
    throw new Error("Invalid relative path.");
}
function revision(resource) {
  const hash = resource.sha256 || resource.md5;
  if (resource.type !== "file" || !hash) throw new Error("Remote file has no usable checksum.");
  return hash;
}
var YandexStore = class {
  constructor(transport, token, root, knownFolders = /* @__PURE__ */ new Set()) {
    this.capabilities = YANDEX_CAPABILITIES;
    this.transport = transport;
    this.token = token;
    this.root = root;
    this.knownFolders = knownFolders;
    this.folderTail = Promise.resolve();
    if (!/^(app:|disk:)\//.test(root) || root.endsWith("/") || root.split("/").slice(1).some((p) => !p || p === "." || p === ".." || /[\\\x00-\x1f\x7f]/.test(p)))
      throw new Error("Invalid Yandex root.");
  }
  full(path) {
    safePath(path);
    return this.root + "/" + path;
  }
  /** Create the configured root with its parents; never overwrite an existing resource. */
  async ensureRoot() {
    const [drive, ...parts] = this.root.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const path = drive + "/" + parts.slice(0, i).join("/");
      if (this.knownFolders.has(path)) continue;
      const existing = await this.resource(path);
      if (existing && existing.type !== "dir") throw new Error("Remote root is not a folder.");
      if (!existing) await this.api("PUT", "", { path });
      this.knownFolders.add(path);
    }
  }
  async api(method, suffix, params, allow404 = false, allow202 = false) {
    const token = await this.token();
    let response;
    try {
      response = await this.transport({
        url: endpoint + suffix + "?" + new URLSearchParams(params),
        method,
        headers: { Authorization: "OAuth " + token }
      });
    } catch {
      throw new Error("Yandex network request failed.");
    }
    if (allow404 && response.status === 404) return null;
    if (response.status < 200 || response.status >= 300)
      throw new Error("Yandex request failed (HTTP " + response.status + ").");
    if (response.status === 202 && !allow202) throw new Error("Yandex operation is still pending.");
    if (response.status === 202) await this.waitOperation(response.json?.href);
    return response.json;
  }
  async resource(path) {
    const value = await this.api("GET", "", { path, fields: "type,name,path,sha256,md5,size,modified" }, true);
    return value === null ? null : value;
  }
  async stat(path) {
    const resource = await this.resource(this.full(path));
    return resource ? { path, revision: revision(resource), size: resource.size } : null;
  }
  async listDir(folder, onItem, allow404 = false) {
    const full = folder ? this.full(folder) : this.root;
    let offset = 0, total;
    do {
      const page = await this.api("GET", "", {
        path: full,
        limit: "1000",
        offset: String(offset),
        fields: "type,_embedded.total,_embedded.items.type,_embedded.items.name,_embedded.items.sha256,_embedded.items.md5,_embedded.items.size"
      }, allow404);
      if (page === null) return;
      const embedded = page?._embedded;
      if (page?.type !== "dir" || !embedded || !Array.isArray(embedded.items) || !Number.isSafeInteger(embedded.total) || embedded.total < 0 || total !== void 0 && total !== embedded.total)
        throw new Error("Incomplete Yandex directory listing.");
      total = embedded.total;
      if (!embedded.items.length && offset < total || offset + embedded.items.length > total)
        throw new Error("Incomplete Yandex directory listing.");
      for (const item of embedded.items) {
        if (!item.name || item.name.includes("/")) throw new Error("Invalid Yandex resource name.");
        const path = folder ? folder + "/" + item.name : item.name;
        safePath(path);
        onItem(item, path);
      }
      offset += embedded.items.length;
    } while (offset < total);
  }
  async listFolder(folder, allow404 = false) {
    const items = [];
    await this.listDir(folder, (item) => items.push({ name: item.name, type: item.type, size: item.size, revision: item.type === "file" ? revision(item) : null }), allow404);
    return items;
  }
  /** A remembered folder may have been deleted elsewhere: forget it and retry once. */
  async withParents(path, operation) {
    const parts = path.split("/");
    const parents = parts.slice(1).map((_, i) => this.full(parts.slice(0, i + 1).join("/")));
    const remembered = parents.some((p) => this.knownFolders.has(p));
    try {
      await this.ensureParents(path);
      return await operation();
    } catch (error) {
      if (!remembered || !String(error?.message).includes("HTTP 409")) throw error;
      parents.forEach((p) => this.knownFolders.delete(p));
      await this.ensureParents(path);
      return operation();
    }
  }
  async put(path, data) {
    await this.withParents(path, async () => {
      const url = await this.link("/upload", path, true);
      const response = await this.transport({ url, method: "PUT", body: new Uint8Array(data).buffer });
      if (response.status < 200 || response.status >= 300 || response.status === 202) throw new Error("Yandex upload failed.");
    });
  }
  /** A 202 answer means the server keeps working: wait for the operation status. */
  async waitOperation(href) {
    if (!href) return;
    const url = new URL(href);
    if (url.protocol !== "https:" || url.hostname !== "cloud-api.yandex.net") throw new Error("Invalid Yandex operation link.");
    for (let attempt = 0; attempt < 30; attempt++) {
      const response = await this.transport({ url: href, method: "GET", headers: { Authorization: "OAuth " + await this.token() } });
      if (response.status !== 200) throw new Error("Yandex request failed (HTTP " + response.status + ").");
      if (response.json?.status === "success") return;
      if (response.json?.status === "failed") throw new Error("Yandex operation failed.");
      await (this.sleep || ((ms) => new Promise((r) => setTimeout(r, ms))))(Math.min(3e3, 250 * 2 ** attempt));
    }
    throw new Error("Yandex operation is still pending.");
  }
  /** Keep the old version by server-side copy; without it the file is not overwritten. */
  async keepVersion(path) {
    if (!this.versions?.enabled()) return;
    const target = versionPath(path, this.versions.device());
    try {
      await this.withParents(target, () => this.api("POST", "/copy", { from: this.full(path), path: this.full(target), overwrite: "false" }, false, true));
      if (!await this.stat(target)) throw new Error("missing");
    } catch {
      throw new Error("Cloud copy failed; file not overwritten.");
    }
  }
  async hasFolder(path) {
    return await this.api("GET", "", { path: this.full(path), fields: "type" }, true) !== null;
  }
  async listTree(folder) {
    const files = [];
    let level = [folder];
    while (level.length) {
      const next = [];
      await mapLimit(level, 8, (dir) => this.listDir(dir, (item, path) => {
        if (item.type === "dir") next.push(path);
        else files.push({ path, revision: revision(item), size: item.size });
      }));
      level = next;
    }
    return files;
  }
  forgetFolders(path) {
    const full = this.full(path);
    for (const folder of [...this.knownFolders]) if (folder === full || folder.startsWith(full + "/")) this.knownFolders.delete(folder);
  }
  async moveFolder(from, to) {
    await this.withParents(to, () => this.api("POST", "/move", { from: this.full(from), path: this.full(to), overwrite: "false" }, false, true));
    this.forgetFolders(from);
  }
  async trashFolder(path) {
    await this.api("DELETE", "", { path: this.full(path), permanently: "false" }, false, true);
    this.forgetFolders(path);
  }
  async move(from, to, expected) {
    if (!this.trusted) await this.guard(from, expected);
    await this.withParents(to, () => this.api("POST", "/move", { from: this.full(from), path: this.full(to), overwrite: "false" }, false, true));
    for (let attempt = 0; attempt < 6; attempt++) {
      const entry = await this.stat(to);
      if (entry) return entry;
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
    throw new Error("Yandex move could not be verified.");
  }
  /** Walk the tree level by level; the shared limiter bounds real parallelism. */
  async list() {
    const entries = [];
    let level = [""];
    while (level.length) {
      const next = [];
      this.walk?.(0, level.length);
      const before = entries.length;
      await mapLimit(level, 8, (folder) => this.listDir(folder, (item, path) => {
        if (path === JOURNAL_DIR || path === VERSIONS_DIR) return;
        if (item.type === "dir") {
          next.push(path);
          this.knownFolders.add(this.full(path));
        } else if (item.type === "file") entries.push({ path, revision: revision(item), size: item.size });
        else throw new Error("Unknown Yandex resource type.");
      }));
      this.walk?.(entries.length - before);
      level = next;
    }
    return entries;
  }
  async download(path) {
    const url = await this.link("/download", path);
    const response = await this.transport({ url, method: "GET" });
    if (response.status !== 200 || !response.body) throw new Error("Yandex download failed.");
    return new Uint8Array(response.body);
  }
  async remove(path) {
    await this.api("DELETE", "", { path: this.full(path), permanently: "true" }, true);
  }
  async guard(path, expected) {
    const current = await this.stat(path);
    if ((current?.revision ?? null) !== expected) throw new Error("Remote file changed.");
  }
  async link(suffix, path, overwrite) {
    const value = await this.api("GET", suffix, {
      path: this.full(path),
      ...overwrite === void 0 ? {} : { overwrite: String(overwrite) }
    });
    if (!value?.href || !value.href.startsWith("https://")) throw new Error("Invalid Yandex transfer link.");
    return value.href;
  }
  async read(path, expected) {
    const data = await this.download(path);
    if (/^[a-f0-9]{64}$/i.test(expected)) {
      if (!await matchesSha256(data, expected)) throw new Error("Remote file changed.");
    } else await this.guard(path, expected);
    return data;
  }
  ensureParents(path) {
    if (!this.capabilities.folders) return Promise.resolve();
    const operation = this.folderTail.then(async () => {
      const parts = path.split("/");
      for (let i = 1; i < parts.length; i++) {
        const parent = this.full(parts.slice(0, i).join("/"));
        if (this.knownFolders.has(parent)) continue;
        const existing = await this.resource(parent);
        if (existing) {
          if (existing.type !== "dir") throw new Error("Remote parent is not a folder.");
        } else {
          await this.api("PUT", "", { path: parent });
        }
        this.knownFolders.add(parent);
      }
    });
    this.folderTail = operation.catch(() => void 0);
    return operation;
  }
  async write(path, data, expected, meta) {
    safePath(path);
    const entry = await this.withParents(path, () => this.upload(path, data, expected));
    if (meta?.mtime) await this.recordTime(path, meta.mtime, entry.revision).catch(() => void 0);
    return entry;
  }
  async recordTime(path, mtime, rev) {
    const response = await this.transport({
      url: "https://cloud-api.yandex.net/v1/disk/resources?path=" + encodeURIComponent(this.full(path)),
      method: "PATCH",
      headers: { Authorization: "OAuth " + await this.token(), "Content-Type": "application/json" },
      body: JSON.stringify({ custom_properties: { vs_mtime: mtime, vs_rev: rev } })
    });
    if (response.status !== 200) throw new Error("Yandex request failed (HTTP " + response.status + ").");
  }
  /** reliable only when the recorded time belongs to exactly this content. */
  async editTime(path) {
    const item = await this.api("GET", "", { path: this.full(path), fields: "type,sha256,md5,modified,custom_properties" }, true);
    if (!item) return null;
    const own = item.custom_properties;
    if (own && own.vs_rev === revision(item) && Number.isFinite(own.vs_mtime)) return { time: own.vs_mtime, reliable: true };
    return { time: Date.parse(item.modified) || 0, reliable: false };
  }
  /** Uploads finishing close together in one folder are checked by one listing. */
  confirm(path) {
    const cut = path.lastIndexOf("/"), folder = cut < 0 ? "" : path.slice(0, cut);
    this.confirmations || (this.confirmations = /* @__PURE__ */ new Map());
    return new Promise((resolve, reject) => {
      let batch = this.confirmations.get(folder);
      if (!batch) {
        this.confirmations.set(folder, batch = []);
        setTimeout(() => void this.confirmBatch(folder, batch), 60);
      }
      batch.push({ path, resolve, reject });
    });
  }
  async confirmBatch(folder, batch) {
    this.confirmations.delete(folder);
    try {
      this.pages || (this.pages = /* @__PURE__ */ new Map());
      if (batch.length > Math.max(1, this.pages.get(folder) || 1)) {
        const found = /* @__PURE__ */ new Map();
        let total = 0;
        await this.listDir(folder, (item, path) => {
          total++;
          if (item.type === "file") found.set(path, { path, revision: revision(item), size: item.size });
        });
        this.pages.set(folder, Math.ceil(total / 1e3));
        for (const x of batch) x.resolve(found.get(x.path) || null);
      } else await Promise.all(batch.map((x) => this.stat(x.path).then(x.resolve, x.reject)));
    } catch (error) {
      for (const x of batch) x.reject(error);
    }
  }
  /** Content-Range parts on the upload link. After a break it continues; a refused part restarts the file. */
  async putParts(path, link, body, expected) {
    const size = this.chunk || 8 * 1024 * 1024, total = body.byteLength;
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", body)), (b) => b.toString(16).padStart(2, "0")).join("");
    let session = await this.parts.load(path);
    const resumed = !!session && session.hash === hash && session.total === total && session.expected === expected;
    if (resumed) this.parts.progress?.(path, session.offset, total, "resumed");
    else session = { url: link, offset: 0, hash, total, expected };
    for (; ; ) {
      const end = Math.min(total, session.offset + size), last = end === total;
      /* A long upload: the cloud file may have changed since it started. */
      if (last && expected !== null && !this.trusted) await this.guard(path, expected);
      let response;
      try {
        response = await this.transport({ url: session.url, method: "PUT", headers: { "Content-Range": `bytes ${session.offset}-${end - 1}/${total}` }, body: body.slice(session.offset, end) });
      } catch {
        throw new Error("Yandex upload failed.");
      }
      if (response.status === 201 || response.status === 200 || response.status === 202 && !last) {
        if (last) return this.parts.save(path, null);
        session.offset = end;
        await this.parts.save(path, session);
        this.parts.progress?.(path, end, total);
        continue;
      }
      /* Server trouble: keep the position for next time. */
      if (response.status === 429 || response.status >= 500) throw new Error("Yandex upload failed (HTTP " + response.status + ").");
      await this.parts.save(path, null);
      if (!resumed) throw new Error("Yandex upload failed (HTTP " + response.status + ").");
      /* The saved link is no longer accepted: start the file again. */
      return this.putParts(path, await this.link("/upload", path, expected !== null), body, expected);
    }
  }
  async upload(path, data, expected) {
    const url = await this.link("/upload", path, expected !== null);
    if (expected !== null && !this.trusted) await this.guard(path, expected);
    if (expected !== null) await this.keepVersion(path);
    const body = new Uint8Array(data).buffer;
    if (this.parts && body.byteLength > (this.chunkFrom || 16 * 1024 * 1024)) await this.putParts(path, url, body, expected);
    else {
      let response;
      try {
        response = await this.transport({ url, method: "PUT", body });
      } catch {
        throw new Error("Yandex upload failed.");
      }
      if (response.status < 200 || response.status >= 300 || response.status === 202)
        throw new Error("Yandex upload failed (HTTP " + response.status + ").");
    }
    const current = await this.confirm(path);
    if (!current) throw new Error("Uploaded file could not be verified.");
    const hash = await crypto.subtle.digest(current.revision.length === 32 ? "MD5" : "SHA-256", body).catch(() => null);
    if (!hash) {
      const actual = await this.read(path, current.revision);
      if (actual.length !== data.length || !actual.every((byte, i) => byte === data[i]))
        throw new Error("Uploaded file checksum mismatch.");
    } else {
      const hex = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
      if (hex !== current.revision.toLowerCase()) throw new Error("Uploaded file checksum mismatch.");
    }
    return current;
  }
  async trash(path, expected) {
    if (!this.trusted) await this.guard(path, expected);
    await this.api("DELETE", "", { path: this.full(path), permanently: "false" });
  }
};

export { YANDEX_CAPABILITIES, endpoint, safePath, revision, YandexStore };
