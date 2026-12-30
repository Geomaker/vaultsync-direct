const assert = require("assert");
const { server, localStore } = require("./sim");
const v = require("./bundle.js");
(async () => {
  const srv = server(); srv.files.clear();
  const enc = await v.createEncryption("correct horse battery");
  const lim = new v.Limiter(8, async () => {});
  let ids = 0; const dev = () => ({ id: "a" + ++ids, local: localStore(), state: {}, cache: null });
  async function sync(d, full) {
    const yd = new v.YandexStore(lim.wrap(srv.transport), async () => "t", "app:/V");
    const journal = new v.JournalStore(yd, { key: "k", cache: d.cache, full, deviceId: d.id, own: d.own, saveOwn: (o) => { d.own = o; } }), e = await enc.openStore(journal);
    const names = (l) => Promise.all(l.map((p) => e.name(p)));
    const r = await v.runSync(d.local, e, d.state, { approveInitial: true, approvedMassDelete: true, deviceName: "d", concurrency: 8, remoteRevisionIsContentSha256: false,
      onRemoteBegin: async (l) => journal.announce(await names(l)), onRemoteEnd: async (l) => journal.announce(await names(l)) });
    assert.strictEqual(r.errors.length, 0, JSON.stringify(r.errors)); d.state = r.state; d.cache = journal.cache;
  }
  const a = dev(), b = dev();
  a.local.map.set("secret/a.md", Buffer.from("one")); await sync(a); await sync(b);
  a.local.map.set("secret/a.md", Buffer.from("two")); a.local.map.set("b.md", Buffer.from("new")); await sync(a); await sync(b);
  assert.strictEqual(b.local.map.get("secret/a.md").toString(), "two"); assert(b.local.map.has("b.md"));
  assert([...srv.files.keys()].every((k) => !k.includes("secret")));
  for (const [k, d] of srv.files) if (k.includes("journal")) assert(!d.toString().includes("secret"));
  a.local.map.delete("b.md"); await sync(a); await sync(b); assert(!b.local.map.has("b.md"));
  console.log("encrypted checks passed");
})().catch((e) => { console.error(e); process.exit(1); });
