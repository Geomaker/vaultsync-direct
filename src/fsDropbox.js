/*
 * Dropbox store (API v2) implementing the common contract (see storage.js).
 * The revision is Dropbox "rev": updates and deletions are checked by the server
 * in the same request. Folders are created by uploads.
 */
import { JOURNAL_DIR } from "./fsJournal.js";
import { safePath } from "./fsYandex.js";
const RPC = "https://api.dropboxapi.com/2";
const CONTENT = "https://content.dropboxapi.com/2";
const MAX_UPLOAD = 150 * 1024 * 1024;
const BLOCK = 4 * 1024 * 1024;
const CHUNK = 8 * 1024 * 1024;
const CHUNK_FROM = 16 * 1024 * 1024;
/** Dropbox reports the offset it expects at different depths of the error. */
const correctOffset = (e) => !e || typeof e !== "object" ? null : Number.isInteger(e.correct_offset) ? e.correct_offset : correctOffset(e.lookup_failed || e.error || null);
const DROPBOX_CAPABILITIES = { id: "dropbox", move: true, folders: false, hash: null, conditionalWrite: true, minPollMs: 6e4, maxConcurrency: 4 };
/** Header values must be ASCII. */
const headerJson = (value) => JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
/** Dropbox content_hash: SHA-256 of the concatenated SHA-256 of 4 MB blocks. */
async function contentHash(data) {
  const bytes = new Uint8Array(data);
  const parts = [];
  for (let at = 0; at < bytes.length; at += BLOCK) parts.push(await sha256(bytes.slice(at, at + BLOCK)));
  const joined = new Uint8Array(parts.length * 32);
  parts.forEach((p, i) => joined.set(p, i * 32));
  return Array.from(await sha256(joined), (b) => b.toString(16).padStart(2, "0")).join("");
}
const failure = (status) => new Error("Dropbox request failed (HTTP " + status + ").");
const notFound = (response) => response.status === 409 && /not_found/.test(response.json?.error_summary || "");
class DropboxStore {
  constructor(transport, token, root, knownFolders = /* @__PURE__ */ new Set(), parts = null) {
    /* parts: { load(path), save(path, session), progress(path, done, total, event) } or null. */
    this.parts = parts;
    this.chunk = CHUNK;
    this.chunkFrom = CHUNK_FROM;
    this.transport = transport;
    this.token = token;
    this.root = root.replace(/^\/+|\/+$/g, "");
    if (this.root) safePath(this.root);
    this.knownFolders = knownFolders;
    this.capabilities = DROPBOX_CAPABILITIES;
  }
  full(path) {
    if (path) safePath(path);
    const full = [this.root, path].filter(Boolean).join("/");
    return full ? "/" + full : "";
  }
  async send(request) {
    const authorization = "Bearer " + await this.token();
    try {
      return await this.transport({ ...request, method: "POST", headers: { Authorization: authorization, ...request.headers } });
    } catch {
      throw new Error("Dropbox network request failed.");
    }
  }
  rpc(endpoint, args) {
    return this.send({ url: RPC + endpoint, headers: { "Content-Type": "application/json" }, body: JSON.stringify(args) });
  }
  entry(path, meta) {
    return { path, revision: meta.rev, size: meta.size };
  }
  async stat(path) {
    const response = await this.rpc("/files/get_metadata", { path: this.full(path) });
    if (notFound(response)) return null;
    if (response.status !== 200) throw failure(response.status);
    return response.json[".tag"] === "file" ? this.entry(path, response.json) : null;
  }
  /** For the conflict log only: Dropbox cannot tell an edit time from an upload time. */
  async editTime(path) {
    const response = await this.rpc("/files/get_metadata", { path: this.full(path) });
    return response.status === 200 ? { time: Date.parse(response.json.client_modified) || 0, reliable: false } : null;
  }
  async entries(folder, recursive) {
    let response = await this.rpc("/files/list_folder", { path: this.full(folder), recursive, limit: 2e3 });
    const found = [];
    for (; ; ) {
      if (notFound(response)) return null;
      if (response.status !== 200 || !Array.isArray(response.json?.entries)) throw failure(response.status);
      found.push(...response.json.entries);
      if (recursive) this.walk?.(response.json.entries.filter((e) => e[".tag"] === "file").length, response.json.entries.filter((e) => e[".tag"] === "folder").length);
      if (!response.json.has_more) return found;
      response = await this.rpc("/files/list_folder/continue", { cursor: response.json.cursor });
    }
  }
  async list() {
    const all = await this.entries("", true);
    if (all === null) throw failure(404);
    /* Only the last part of path_display has reliable case: rebuild from each folder's name. */
    const names = new Map(all.map((e) => [e.path_lower, e.name]));
    const depth = this.root ? this.root.split("/").length : 0;
    const files = [];
    for (const e of all) {
      if (e[".tag"] !== "file") continue;
      const parts = e.path_lower.split("/").slice(1);
      const path = parts.slice(depth).map((part, i) => names.get("/" + parts.slice(0, depth + i + 1).join("/")) ?? part).join("/");
      if (path === JOURNAL_DIR || path.startsWith(JOURNAL_DIR + "/")) continue;
      safePath(path);
      files.push(this.entry(path, e));
    }
    return files;
  }
  async listFolder(folder, allow404 = false) {
    const all = await this.entries(folder, false);
    if (all === null) {
      if (allow404) return [];
      throw failure(404);
    }
    return all.map((e) => ({ name: e.name, type: e[".tag"] === "folder" ? "dir" : "file", size: e.size, revision: e.rev ?? null }));
  }
  async ensureRoot() {
    if (!this.root) return;
    const response = await this.rpc("/files/create_folder_v2", { path: this.full(""), autorename: false });
    if (response.status !== 200 && !(response.status === 409 && /conflict/.test(response.json?.error_summary || ""))) throw failure(response.status);
  }
  async fetch(arg) {
    const response = await this.send({ url: CONTENT + "/files/download", headers: { "Dropbox-API-Arg": headerJson({ path: arg }) } });
    if (response.status !== 200 || !response.body) throw failure(notFound(response) ? 404 : response.status);
    const data = new Uint8Array(response.body);
    let meta;
    try {
      meta = JSON.parse(response.headers["dropbox-api-result"]);
    } catch {
    }
    if (meta?.content_hash && meta.content_hash !== await contentHash(data)) throw new Error("Downloaded file checksum mismatch.");
    return data;
  }
  download(path) {
    return this.fetch(this.full(path));
  }
  /** One request: exactly the planned version is fetched. */
  read(path, expected) {
    safePath(path);
    return this.fetch("rev:" + expected);
  }
  async upload(path, data, mode, mtime) {
    const bytes = new Uint8Array(data);
    if (!this.parts && bytes.length > MAX_UPLOAD) throw new Error("The file is too large for Dropbox.");
    const args = { path: this.full(path), mode, autorename: false, mute: true, strict_conflict: mode !== "overwrite", content_hash: await contentHash(bytes) };
    if (mtime) args.client_modified = new Date(mtime).toISOString().replace(/\.\d+Z$/, "Z");
    if (this.parts && bytes.length > this.chunkFrom) return this.uploadInParts(path, bytes, args);
    const response = await this.send({ url: CONTENT + "/files/upload", headers: { "Content-Type": "application/octet-stream", "Dropbox-API-Arg": headerJson(args) }, body: bytes.slice().buffer });
    if (response.status === 409 && /conflict/.test(response.json?.error_summary || "")) throw new Error("Remote file changed.");
    if (response.status !== 200 || !response.json?.rev) throw new Error("Dropbox upload failed (HTTP " + response.status + ").");
    return this.entry(path, response.json);
  }
  part(endpoint, args, chunk) {
    return this.send({ url: CONTENT + "/files/upload_session/" + endpoint, headers: { "Content-Type": "application/octet-stream", "Dropbox-API-Arg": headerJson(args) }, body: chunk.slice().buffer });
  }
  /** Resumable: the session and offset are saved after every part. The version is checked at finish. */
  async uploadInParts(path, bytes, args, restarted = false) {
    const { content_hash, ...commit } = args;
    let session = await this.parts.load(path);
    if (session?.hash !== content_hash || session.size !== bytes.length) session = null;
    if (session) this.parts.progress?.(path, session.offset, bytes.length, "resumed");
    else {
      const first = bytes.subarray(0, this.chunk);
      const started = await this.part("start", { close: false }, first);
      if (started.status !== 200 || !started.json?.session_id) throw new Error("Dropbox upload failed (HTTP " + started.status + ").");
      session = { id: started.json.session_id, offset: first.length, hash: content_hash, size: bytes.length };
      await this.parts.save(path, session);
    }
    for (; ; ) {
      const chunk = bytes.subarray(session.offset, session.offset + this.chunk);
      const last = session.offset + chunk.length >= bytes.length;
      const cursor = { session_id: session.id, offset: session.offset };
      const response = await this.part(last ? "finish" : "append_v2", last ? { cursor, commit, content_hash: await contentHash(chunk) } : { cursor, close: false }, chunk);
      if (response.status === 200) {
        if (!last) {
          session.offset += chunk.length;
          await this.parts.save(path, session);
          this.parts.progress?.(path, session.offset, bytes.length);
          continue;
        }
        await this.parts.save(path, null);
        if (!response.json?.rev) throw new Error("Dropbox upload failed (HTTP 200).");
        return this.entry(path, response.json);
      }
      const offset = correctOffset(response.json?.error);
      if (response.status === 409 && offset !== null && offset >= 0 && offset < bytes.length) {
        session.offset = offset;
        continue;
      }
      /* Server trouble or throttling: keep the session and continue next time. */
      if (response.status !== 409) throw new Error("Dropbox upload failed (HTTP " + response.status + ").");
      await this.parts.save(path, null);
      const summary = response.json?.error_summary || "";
      if (/not_found/.test(summary) && !restarted) return this.uploadInParts(path, bytes, args, true);
      if (/conflict/.test(summary)) throw new Error("Remote file changed.");
      throw new Error("Dropbox upload failed (HTTP " + response.status + ").");
    }
  }
  write(path, data, expected, meta) {
    safePath(path);
    return this.upload(path, data, expected === null ? "add" : { ".tag": "update", update: expected }, meta?.mtime);
  }
  async put(path, data) {
    return (await this.upload(path, data, "overwrite")).revision;
  }
  async remove(path) {
    const response = await this.rpc("/files/delete_v2", { path: this.full(path) });
    if (response.status !== 200 && !notFound(response)) throw failure(response.status);
  }
  async trash(path, expected) {
    const response = await this.rpc("/files/delete_v2", { path: this.full(path), parent_rev: expected });
    if (response.status === 409) throw new Error("Remote file changed.");
    if (response.status !== 200) throw failure(response.status);
  }
  async move(from, to, expected) {
    if ((await this.stat(from))?.revision !== expected) throw new Error("Remote file changed.");
    const response = await this.rpc("/files/move_v2", { from_path: this.full(from), to_path: this.full(to), autorename: false });
    if (response.status !== 200) throw failure(response.status);
    return this.entry(to, response.json.metadata);
  }
}
export { DropboxStore, DROPBOX_CAPABILITIES, contentHash, headerJson };
