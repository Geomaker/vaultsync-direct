/* In-memory imitation of the Dropbox API calls the plugin uses, built from the documentation. */
const crypto = require("crypto");
const sha = (b) => crypto.createHash("sha256").update(b).digest();
const contentHash = (d) => { const parts = []; for (let i = 0; i < d.length; i += 4194304) parts.push(sha(d.subarray(i, i + 4194304))); return sha(Buffer.concat(parts)).toString("hex"); };
function fakeDropbox() {
  const files = new Map(), folders = new Map(), revs = new Map(), s = { files, log: [], token: [] };
  let next = 0;
  const lower = (p) => p.toLowerCase();
  const parents = (path) => { const parts = path.split("/").slice(1); for (let i = 1; i < parts.length; i++) { const f = "/" + parts.slice(0, i).join("/"); if (!folders.has(lower(f))) folders.set(lower(f), f); } };
  const meta = (path, f) => ({ ".tag": "file", name: path.split("/").pop(), path_lower: lower(path), path_display: path, rev: f.rev, size: f.data.length, content_hash: contentHash(f.data) });
  const dir = (path) => ({ ".tag": "folder", name: path.split("/").pop(), path_lower: lower(path), path_display: path });
  const reply = (status, json, extra) => ({ status, json, headers: {}, ...extra });
  const missing = () => reply(409, { error_summary: "path/not_found/.." }), conflict = () => reply(409, { error_summary: "path/conflict/file/.." });
  const store = (path, data) => { const f = { path, data, rev: "rev" + ++next }; files.set(lower(path), f); revs.set(f.rev, f); parents(path); return reply(200, meta(path, f)); };
  s.handle = async ({ url, headers, body }) => {
    const endpoint = url.replace(/^https:\/\/[^/]+\/2/, "");
    s.log.push(endpoint);
    if (!/^Bearer /.test(headers.Authorization)) return reply(401, {});
    const header = headers["Dropbox-API-Arg"];
    if (header && /[^\x20-\x7e]/.test(header)) return reply(400, {});
    const arg = JSON.parse(header ?? body);
    if (endpoint.startsWith("/files/upload_session/")) {
      const chunk = Buffer.from(body), sessions = s.sessions || (s.sessions = new Map());
      if (endpoint.endsWith("start")) { const id = "s" + ++next; sessions.set(id, chunk); return reply(200, { session_id: id }); }
      const data = sessions.get(arg.cursor.session_id);
      if (!data) return reply(409, { error_summary: "lookup_failed/not_found/.." });
      if (s.breakAt && data.length >= s.breakAt) { s.breakAt = 0; return reply(400, {}); }
      if (arg.cursor.offset !== data.length) return reply(409, { error_summary: "incorrect_offset/..", error: { correct_offset: data.length } });
      const all = Buffer.concat([data, chunk]); sessions.set(arg.cursor.session_id, all);
      if (endpoint.endsWith("append_v2")) return reply(200, null);
      const current = files.get(lower(arg.commit.path));
      if (arg.commit.mode === "add" && current) return conflict();
      if (arg.commit.mode[".tag"] === "update" && current?.rev !== arg.commit.mode.update) return conflict();
      return store(arg.commit.path, all);
    }
    if (endpoint === "/files/upload") {
      const data = Buffer.from(body), current = files.get(lower(arg.path));
      if (arg.content_hash && arg.content_hash !== contentHash(data)) return reply(409, { error_summary: "content_hash_mismatch" });
      if (arg.mode === "add" && current) return conflict();
      if (arg.mode[".tag"] === "update" && current?.rev !== arg.mode.update) return conflict();
      return store(current?.path ?? arg.path, data);
    }
    if (endpoint === "/files/download") {
      const f = arg.path.startsWith("rev:") ? revs.get(arg.path.slice(4)) : files.get(lower(arg.path));
      if (!f) return missing();
      return reply(200, void 0, { arrayBuffer: new Uint8Array(f.data).buffer, headers: { "Dropbox-API-Result": JSON.stringify(meta(f.path, f)).replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")) } });
    }
    const path = arg.path ?? "", key = lower(path);
    if (endpoint === "/files/get_metadata") return files.has(key) ? reply(200, meta(files.get(key).path, files.get(key))) : folders.has(key) ? reply(200, dir(folders.get(key))) : missing();
    if (endpoint === "/files/list_folder") {
      if (path && !folders.has(key)) return missing();
      const inside = (k) => k.startsWith(key + "/") && (arg.recursive || !k.slice(key.length + 1).includes("/"));
      const all = [...[...folders].filter(([k]) => inside(k)).map(([, v]) => dir(v)), ...[...files].filter(([k]) => inside(k)).map(([, f]) => meta(f.path, f))];
      s.page = all.slice(2); return reply(200, { entries: all.slice(0, 2), has_more: all.length > 2, cursor: "c" });
    }
    if (endpoint === "/files/list_folder/continue") { const rest = s.page; s.page = rest.slice(2); return reply(200, { entries: rest.slice(0, 2), has_more: rest.length > 2, cursor: "c" }); }
    if (endpoint === "/files/create_folder_v2") { if (folders.has(key)) return conflict(); parents(path + "/x"); return reply(200, {}); }
    if (endpoint === "/files/delete_v2") {
      const f = files.get(key);
      if (arg.parent_rev && f?.rev !== arg.parent_rev) return reply(409, { error_summary: "path_write/conflict/.." });
      if (!f) return reply(409, { error_summary: "path_lookup/not_found/.." });
      files.delete(key); return reply(200, {});
    }
    if (endpoint === "/files/move_v2") {
      const f = files.get(lower(arg.from_path));
      if (!f) return missing();
      if (files.has(lower(arg.to_path))) return conflict();
      files.delete(lower(arg.from_path)); f.path = arg.to_path; files.set(lower(arg.to_path), f); parents(arg.to_path);
      return reply(200, { metadata: meta(f.path, f) });
    }
    return reply(400, {});
  };
  return s;
}
module.exports = { fakeDropbox, contentHash };
