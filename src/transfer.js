/* First copy in one direction, like "rclone copy" (add and replace) or "rclone sync" (mirror). */
import { mapLimit } from "./pool.js";
const hex = async (data) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(data))), (b) => b.toString(16).padStart(2, "0")).join("");
/** Are both files identical? History and Yandex checksums avoid reading the cloud. */
async function identical(local, remote, l, r, state, contentRevision) {
  const known = state[l.path];
  if (known?.localRevision === l.revision && known.remoteRevision === r.revision) return true;
  const data = await local.read(l.path, l.revision);
  if (contentRevision) return await hex(data) === r.revision.toLowerCase();
  return await hex(data) === await hex(await remote.read(r.path, r.revision));
}
/** direction: "download" (cloud to device) or "upload". Builds the plan without changing anything. */
async function planCopy(local, remote, { direction, mirror, state = {}, contentRevision = false, maxBytes = 0, job = null }) {
  const [ls, rs] = await Promise.all([local.list(), remote.list()]);
  const size = (e) => e.size ?? (Number(String(e.revision).split(":")[1]) || 0);
  const big = new Set(maxBytes ? [...ls, ...rs].filter((e) => size(e) > maxBytes).map((e) => e.path) : []);
  const l = new Map(ls.filter((e) => !big.has(e.path)).map((e) => [e.path, e]));
  const r = new Map(rs.filter((e) => !big.has(e.path)).map((e) => [e.path, e]));
  const [source, target] = direction === "download" ? [r, l] : [l, r];
  if (mirror && !source.size) throw new Error("The source is empty; mirroring is refused.");
  const add = [], replace = [], remove = [], same = [];
  let compared = 0;
  await mapLimit([...source.keys()].sort(), 4, async (path) => {
    job?.check();
    job?.progress(++compared, source.size);
    if (!target.has(path)) add.push({ path, l: l.get(path), r: r.get(path) });
    else {
      const item = { path, l: l.get(path), r: r.get(path) };
      (await identical(local, remote, item.l, item.r, state, contentRevision) ? same : replace).push(item);
    }
  });
  if (mirror) {
    for (const path of target.keys()) if (!source.has(path)) remove.push({ path, l: l.get(path), r: r.get(path) });
  }
  return { direction, mirror, add, replace, remove, same, skipped: [...big] };
}
/** Returns the history of files now equal on both sides. Deletions run only after all copies succeed. */
async function runCopy(local, remote, plan, onAction, job = null) {
  const download = plan.direction === "download";
  const state = {}, errors = [];
  const record = (path, l, r, hash) => state[path] = { localRevision: l.revision, remoteRevision: r.revision, ...hash && { hash } };
  for (const x of plan.same) record(x.path, x.l, x.r);
  let finished = 0;
  const total = plan.add.length + plan.replace.length + plan.remove.length;
  const attempt = async (kind, x, task) => {
    /* Stopping leaves copied files; nothing further starts. */
    if (job?.cancelled) return;
    try {
      await task();
      onAction?.({ kind, path: x.path });
      job?.progress(++finished, total);
    } catch (error) {
      errors.push({ path: x.path, message: error instanceof Error ? error.message : "Sync failed" });
    }
  };
  await mapLimit([...plan.add, ...plan.replace], 4, (x) => attempt(download ? "download" : "upload", x, async () => {
    if (download) {
      const data = await remote.read(x.path, x.r.revision);
      record(x.path, await local.write(x.path, data, x.l?.revision ?? null), x.r, await hex(data));
    } else {
      const data = await local.read(x.path, x.l.revision);
      record(x.path, x.l, await remote.write(x.path, data, x.r?.revision ?? null), await hex(data));
    }
  }));
  if (!errors.length && !job?.cancelled) {
    await mapLimit(plan.remove, 4, (x) => attempt(download ? "trashLocal" : "trashRemote", x, () => download ? local.trash(x.path, x.l.revision) : remote.trash(x.path, x.r.revision)));
  }
  return { state, errors, stopped: !!job?.cancelled };
}
export { planCopy, runCopy };
