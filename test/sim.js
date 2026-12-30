const crypto = require("crypto"), vm = require("vm"), fs = require("fs");
if (!globalThis.crypto) globalThis.crypto = crypto.webcrypto;
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
function server() {
  const files = new Map(), dirs = new Set(["disk:/", "app:", "app:/V"]);
  const s = { count: 0, dirs, files, throttle: 0 };
  s.transport = async function({ url, method, body }) {
    s.count++; if (s.log) s.log.push(method + " " + url);
    if (s.throttle > 0) { s.throttle--; return { status: 429, json: {} }; }
    const u = new URL(url);
    if (u.host === "up") {
      const key = u.searchParams.get("p"), headers = arguments[0].headers || {};
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers["Content-Range"] || "");
      if (!range) { files.set(key, Buffer.from(body)); return { status: 201 }; }
      const parts = s.parts || (s.parts = new Map()), have = parts.get(key) || Buffer.alloc(0);
      s.ranges = (s.ranges || []).concat(headers["Content-Range"]);
      if (s.breakAt && +range[1] >= s.breakAt) { s.breakAt = 0; return { status: 500 }; }
      if (+range[1] !== have.length && +range[1] !== 0) return { status: 416 };
      const all = Buffer.concat([+range[1] ? have : Buffer.alloc(0), Buffer.from(body)]);
      if (all.length < +range[3]) { parts.set(key, all); return { status: 202 }; }
      parts.delete(key); files.set(key, all); return { status: 201 };
    }
    if (u.host === "down") { const d = files.get(u.searchParams.get("p")); return { status: 200, body: new Uint8Array(d).buffer }; }
    let p = u.searchParams.get("path"); if (p === "app:/") p = "app:"; const meta = (k) => ({ type: "file", name: k.split("/").pop(), sha256: sha(files.get(k)), size: files.get(k).length });
    const no = { status: 404, json: { error: "DiskNotFoundError" } };
    if (u.pathname.includes("/operations")) return { status: 200, json: { status: "success" } };
    if (u.pathname.endsWith("/move") || u.pathname.endsWith("/copy")) {
      const from = u.searchParams.get("from"), keep = u.pathname.endsWith("/copy"), folder = dirs.has(from);
      if (s.noMove && !keep || s.noCopy && keep) return { status: 500, json: {} };
      if (files.has(p) || dirs.has(p) || !dirs.has(p.slice(0, p.lastIndexOf("/")))) return { status: 409, json: {} };
      const under = (k) => k === from || k.startsWith(from + "/");
      for (const k of [...files.keys()].filter(under)) { files.set(p + k.slice(from.length), files.get(k)); if (!keep) files.delete(k); }
      for (const k of [...dirs].filter(under)) { dirs.add(p + k.slice(from.length)); if (!keep) dirs.delete(k); }
      return folder ? { status: 202, json: { href: "https://cloud-api.yandex.net/v1/disk/operations?id=1" } } : { status: 201, json: {} };
    }
    if (u.pathname.endsWith("/upload") && !dirs.has(p.slice(0, p.lastIndexOf("/")))) return { status: 409, json: {} };
    if (u.pathname.endsWith("/upload")) return u.searchParams.get("overwrite") !== "true" && files.has(p) ? { status: 409, json: {} } : { status: 200, json: { href: "https://up/?p=" + encodeURIComponent(p), method: "PUT" } };
    if (u.pathname.endsWith("/download")) return files.has(p) ? { status: 200, json: { href: "https://down/?p=" + encodeURIComponent(p) } } : no;
    if (method === "PUT") { if (dirs.has(p)) return { status: 409, json: {} }; dirs.add(p); return { status: 201, json: {} }; }
    if (method === "DELETE") { if (dirs.has(p)) { for (const k of [...files.keys()]) if (k.startsWith(p + "/")) files.delete(k); for (const k of [...dirs]) if (k === p || k.startsWith(p + "/")) dirs.delete(k); return { status: 202, json: { href: "https://cloud-api.yandex.net/v1/disk/operations?id=2" } }; } files.delete(p); return { status: 204 }; }
    if (files.has(p)) return { status: 200, json: meta(p) };
    if (!dirs.has(p)) return no;
    const pre = p.endsWith("/") ? p : p + "/", direct = (k) => k.startsWith(pre) && k.length > pre.length && !k.slice(pre.length).includes("/");
    const all = [...[...dirs].filter(direct).map((k) => ({ type: "dir", name: k.slice(pre.length) })), ...[...files.keys()].filter(direct).map(meta)];
    const o = +u.searchParams.get("offset") || 0, l = +u.searchParams.get("limit") || 20;
    return { status: 200, json: { type: "dir", _embedded: { total: all.length, items: all.slice(o, o + l) } } };
  };
  return s;
}
function localStore(map = new Map()) {
  const e = (p) => ({ path: p, revision: sha(map.get(p)), size: map.get(p).length });
  return { map, list: async () => [...map.keys()].map(e), stat: async (p) => map.has(p) ? e(p) : null,
    read: async (p) => new Uint8Array(map.get(p)), write: async (p, d) => { map.set(p, Buffer.from(d)); return e(p); }, trash: async (p) => { map.delete(p); } };
}
module.exports = { server, localStore };
