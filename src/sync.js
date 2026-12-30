import { moveFolders, trashFolders } from "./folderOps.js";
import { byteBudget } from "./pool.js";
function index(entries) {
  const result = /* @__PURE__ */ new Map();
  for (const entry of entries) {
    if (!entry.path || entry.path.startsWith("/") || entry.path.split("/").some((p) => !p || p === "." || p === "..") || result.has(entry.path))
      throw new Error("Invalid or duplicate path in store listing");
    result.set(entry.path, entry);
  }
  return result;
}
function planSync(localEntries, remoteEntries, state) {
  const local = index(localEntries), remote = index(remoteEntries);
  const paths = /* @__PURE__ */ new Set([...local.keys(), ...remote.keys(), ...Object.keys(state)]);
  const actions = [];
  for (const path of [...paths].sort()) {
    const l = local.get(path) ?? null, r = remote.get(path) ?? null;
    const base = Object.prototype.hasOwnProperty.call(state, path) ? state[path] : void 0;
    let kind;
    if (l && r) {
      if (base && l.revision === base.localRevision && r.revision === base.remoteRevision) continue;
      if (base && l.revision === base.localRevision) kind = "download";
      else if (base && r.revision === base.remoteRevision) kind = "upload";
      else kind = "compare";
    } else if (l) {
      kind = base ? l.revision === base.localRevision ? "trashLocal" : "upload" : "upload";
    } else if (r) {
      kind = base ? r.revision === base.remoteRevision ? "trashRemote" : "download" : "download";
    }
    if (kind) actions.push({ path, kind, local: l, remote: r });
  }
  return actions;
}
const modifiedAt = (e) => Number(String(e?.revision).split(":")[0]) || 0;
/** "local", "remote" or null when the times cannot decide. */
function newerSide(localTime, cloud, now = Date.now()) {
  if (!localTime || !cloud?.reliable || !cloud.time) return null;
  if (localTime > now + 3e5 || cloud.time > now + 3e5) return null;
  if (Math.abs(localTime - cloud.time) < 1e4) return null;
  return localTime > cloud.time ? "local" : "remote";
}
function sizeOf(e) {
  return e ? e.size ?? (Number(String(e.revision).split(":")[1]) || 0) : 0;
}
function equalBytes(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
async function matchesSha256(data, revision2) {
  if (!/^[a-f0-9]{64}$/i.test(revision2)) return false;
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(data).buffer);
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return hex === revision2.toLowerCase();
}
/** A vanished remote file and a new local file with identical bytes are one move. */
async function detectMoves(local, actions, previous, contentRevision = true) {
  const gone = actions.filter((a) => a.kind === "trashRemote");
  if (!gone.length) return actions;
  const moved = /* @__PURE__ */ new Map(), used = /* @__PURE__ */ new Set();
  for (const added of actions) {
    if (added.kind !== "upload" || added.remote || previous[added.path]) continue;
    const same = gone.filter((g) => !used.has(g) && sizeOf(g.remote) === sizeOf(added.local));
    if (!same.length) continue;
    let data;
    try {
      data = await local.read(added.path, added.local.revision);
    } catch {
      continue;
    }
    for (const g of same) {
      const known = contentRevision ? g.remote.revision : previous[g.path]?.hash;
      if (!known || !await matchesSha256(data, known)) continue;
      used.add(g);
      moved.set(added, { path: added.path, from: g.path, kind: "move", local: added.local, remote: g.remote });
      break;
    }
  }
  return actions.filter((a) => !used.has(a)).map((a) => moved.get(a) || a);
}
async function sha256Hex(data) {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(data).buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
/** Touched but identical files: update the record instead of uploading. */
async function skipUnchanged(local, entries, previous, contentRevision, backfill) {
  const result = { ...previous };
  for (const entry of entries) {
    const old = previous[entry.path];
    if (!old) continue;
    const known = old.hash || (contentRevision && /^[a-f0-9]{64}$/i.test(old.remoteRevision) ? old.remoteRevision : null);
    const touched = old.localRevision !== entry.revision;
    const missing = !known && !touched && backfill > 0;
    if (!(touched && known) && !missing) continue;
    if (missing) backfill--;
    try {
      const data = await local.read(entry.path, entry.revision);
      if (missing) result[entry.path] = { ...old, hash: await sha256Hex(data) };
      else if (await matchesSha256(data, known)) result[entry.path] = { ...old, localRevision: entry.revision };
    } catch {
    }
  }
  return result;
}
async function runSync(local, remote, previous, options) {
  const [ls, rs] = await Promise.all([local.list(), remote.list()]);
  if (options.storeContentHash) previous = await skipUnchanged(local, ls, previous, options.remoteRevisionIsContentSha256, options.partial ? 0 : 20);
  const big = new Set(options.maxBytes ? [...ls, ...rs].filter((e) => sizeOf(e) > options.maxBytes).map((e) => e.path) : []);
  /* The cloud cannot take these; downloads stay possible. */
  if (options.maxUploadBytes) for (const e of ls) if (sizeOf(e) > options.maxUploadBytes) big.add(e.path);
  let actions = planSync(ls, rs, previous).filter((a) => !big.has(a.path));
  if (remote.move) actions = await detectMoves(local, actions, previous, options.remoteRevisionIsContentSha256);
  if (options.dryRun) return { state: previous, actions, errors: [], approvalRequired: null };
  const state = { ...previous };
  const result = { state, actions, errors: [], approvalRequired: null, skipped: [...big] };
  if (!Object.keys(previous).length && actions.length && !options.approveInitial) {
    result.approvalRequired = "initial";
    return result;
  }
  const deletes = actions.filter((a) => a.kind === "trashLocal" || a.kind === "trashRemote").length;
  const count = Math.max(options.totalKnown || 0, new Set([...ls, ...rs].map((e) => e.path)).size);
  const emptySideDeletion = !options.partial && actions.some((a) => a.kind === "trashLocal" && rs.length === 0 || a.kind === "trashRemote" && ls.length === 0);
  if ((emptySideDeletion || deletes >= (options.massDeleteCount ?? 10) && deletes > count * (options.massDeletePercent ?? 20) / 100) && !options.approveMassDelete) {
    result.approvalRequired = "massDelete";
    return result;
  }
  const overwrites = actions.filter((a) => a.kind === "upload" && a.remote || a.kind === "download" && a.local || a.kind === "compare").length;
  if (overwrites >= 10 && overwrites > count * 0.2 && !options.approveMassOverwrite) {
    result.approvalRequired = "massOverwrite";
    return result;
  }
  let dirty = 0;
  let checkpointFailure;
  let saveTail = Promise.resolve();
  const batchSize = Number.isSafeInteger(options.checkpointEvery) && options.checkpointEvery > 0 ? options.checkpointEvery : 1;
  class CheckpointError extends Error {
  }
  async function checkpoint() {
    if (!dirty) return;
    try {
      await options.onState?.({ ...state });
    } catch {
      checkpointFailure = new CheckpointError("Could not persist sync history.");
      throw checkpointFailure;
    }
    dirty = 0;
  }
  function save(path, value) {
    const result2 = saveTail.then(async () => {
      if (checkpointFailure) throw checkpointFailure;
      if (value) Object.defineProperty(state, path, { value, enumerable: true, configurable: true, writable: true });
      else delete state[path];
      dirty++;
      if (dirty >= batchSize) await checkpoint();
    });
    saveTail = result2.catch(() => void 0);
    return result2;
  }
  async function execute(action) {
    const { path, local: l, remote: r } = action;
    try {
      let le = l, re = r, hash = previous[path]?.hash;
      const remember = async (data) => {
        if (options.storeContentHash) hash = await sha256Hex(data);
      };
      if (action.kind === "move") {
        const { from } = action;
        if (await local.stat(from)) throw new Error("Local path changed");
        try {
          re = await remote.move(from, path, r.revision);
        } catch {
          const data = await local.read(path, l.revision);
          re = await remote.stat(path);
          if (!re) re = await remote.write(path, data, null);
          else if (!options.remoteRevisionIsContentSha256 || !await matchesSha256(data, re.revision)) throw new Error("Remote file changed.");
          if (await remote.stat(from)) await remote.trash(from, r.revision);
        }
        hash = previous[from]?.hash;
        await save(from);
      } else if (action.kind === "upload") {
        const data = await local.read(path, l.revision);
        await remember(data);
        re = await remote.write(path, data, r?.revision ?? null, options.recordTime ? { mtime: modifiedAt(l) } : void 0);
      } else if (action.kind === "download") {
        const data = await remote.read(path, r.revision);
        await remember(data);
        le = await local.write(path, data, l?.revision ?? null);
      } else if (action.kind === "compare") {
        const ldata = await local.read(path, l.revision);
        await remember(ldata);
        const identical = options.remoteRevisionIsContentSha256 && await matchesSha256(ldata, r.revision);
        const rdata = identical ? null : await remote.read(path, r.revision);
        if (rdata && !equalBytes(ldata, rdata)) {
          const base = previous[path];
          const reason = !base ? "noHistory" : sizeOf(l) === Number(String(base.localRevision).split(":")[1]) ? "localMismatch" : "bothChanged";
          const cloud = await remote.editTime?.(path).catch(() => null);
          let outcome = "both";
          const chosen = options.choiceFor?.(path, l, r);
          const policy = chosen || options.conflictPolicy;
          if (policy === "ask") {
            options.onAsk?.({ path, reason, localRevision: l.revision, remoteRevision: r.revision, localSize: sizeOf(l), localTime: modifiedAt(l), remoteSize: rdata.length, remoteTime: cloud?.time || 0 });
            return;
          }
          /* Without history only an explicit answer may pick a side. */
          const side = policy === "newer" && base ? newerSide(modifiedAt(l), cloud) : (policy === "local" || policy === "remote") && (base || chosen) ? policy : null;
          if (side) {
            const newer = side;
            try {
              if (newer === "local") {
                await options.keepLoser(path, rdata);
                re = await remote.write(path, ldata, r.revision, { mtime: modifiedAt(l) });
                outcome = "local";
              } else if (newer === "remote") {
                await options.keepLoser(path, ldata, true);
                le = await local.write(path, rdata, l.revision);
                await remember(rdata);
                outcome = "remote";
              }
            } catch (error) {
              if (!String(error?.message).startsWith("Backup failed")) throw error;
            }
          }
          if (outcome === "both") {
            const slash = path.lastIndexOf("/"), dot = path.lastIndexOf(".");
            const split = dot > slash ? dot : path.length;
            const device = options.deviceName.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40) || "device";
            const stamp = String(r.revision).replace(/[^a-zA-Z0-9]/g, "").slice(0, 8);
            const copy = path.slice(0, split) + ` (conflict ${options.cloudWord || "cloud"} ${device} ${stamp})` + path.slice(split);
            if (!await local.stat(copy)) await local.write(copy, rdata, null);
            re = await remote.write(path, ldata, r.revision, options.recordTime ? { mtime: modifiedAt(l) } : void 0);
          }
          options.onConflict?.({ path, reason, outcome, localSize: sizeOf(l), localTime: modifiedAt(l), remoteSize: rdata.length, remoteTime: cloud?.time || 0 });
        }
      } else if (action.kind === "trashLocal") {
        if (await remote.stat(path)) throw new Error("Remote path changed");
        await local.trash(path, l.revision);
        await save(path);
        options.onAction?.(action);
        return;
      } else if (action.kind === "trashRemote") {
        if (await local.stat(path)) throw new Error("Local path changed");
        await remote.trash(path, r.revision);
        await save(path);
        options.onAction?.(action);
        return;
      }
      await save(path, { localRevision: le.revision, remoteRevision: re.revision, ...hash && { hash } });
      options.onAction?.(action);
    } catch (error) {
      if (error instanceof CheckpointError) throw error;
      result.errors.push({ path, message: error instanceof Error ? error.message : "Sync failed" });
    }
  }
  let workerFailure;
  const workers = Number.isSafeInteger(options.concurrency) ? Math.min(16, Math.max(1, options.concurrency)) : 1;
  async function runPhase(phase) {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(workers, phase.length) }, async () => {
      while (!checkpointFailure && !workerFailure && next < phase.length) {
        try {
          const action = phase[next++];
          await budget(Math.max(sizeOf(action.local), sizeOf(action.remote)), () => execute(action));
        } catch (error) {
          workerFailure = error;
        }
      }
    }));
  }
  const deletions = actions.filter((a) => a.kind === "trashLocal" || a.kind === "trashRemote");
  const budget = byteBudget(options.memoryBytes || 64 * 1024 * 1024);
  const remoteChanges = actions.filter((a) => a.kind === "upload" || a.kind === "compare" || a.kind === "trashRemote" || a.kind === "move").flatMap((a) => a.from ? [a.from, a.path] : [a.path]);
  options.onPlan?.(actions.length);
  if (remoteChanges.length) await options.onRemoteBegin?.(remoteChanges);
  try {
  const transfers = actions.filter((a) => a.kind !== "trashLocal" && a.kind !== "trashRemote").sort((a, b) => sizeOf(a.local || a.remote) - sizeOf(b.local || b.remote));
  const finish = async (action) => {
    if (action.kind === "move") {
      const old = previous[action.from];
      await save(action.from);
      await save(action.path, { localRevision: action.local.revision, remoteRevision: action.remote.revision, ...old?.hash && { hash: old.hash } });
    } else await save(action.path);
    options.onAction?.(action);
  };
  let grouped = /* @__PURE__ */ new Set();
  if (options.folderOps) {
    grouped = await moveFolders(options.folderOps.remote, options.folderOps.local, actions);
    for (const action of grouped) await finish(action);
  }
  await runPhase(transfers.filter((a) => !grouped.has(a)));
  let removals = deletions;
  if (options.folderOps && !result.errors.length && !checkpointFailure && !workerFailure) {
    const removed = await trashFolders(options.folderOps.remote, options.folderOps.local, deletions);
    for (const action of removed) await finish(action);
    removals = deletions.filter((a) => !removed.has(a));
  }
  if (!result.errors.length && !checkpointFailure && !workerFailure) await runPhase(removals);
  else for (const action of removals)
    result.errors.push({ path: action.path, message: "Deletion deferred after transfer failure." });
  } finally {
    if (remoteChanges.length) await options.onRemoteEnd?.(remoteChanges);
  }
  if (workerFailure) throw workerFailure;
  if (checkpointFailure) throw checkpointFailure;
  const present = /* @__PURE__ */ new Set([...ls.map((e) => e.path), ...rs.map((e) => e.path)]);
  for (const path of Object.keys(state)) if (!present.has(path)) await save(path);
  await checkpoint();
  return result;
}

export { detectMoves, index, planSync, sizeOf, equalBytes, matchesSha256, runSync };
