/* Group per-file moves and deletions into one server-side folder command. A folder is
 * touched only when the live cloud folder holds exactly the files being handled. */
const MIN_FILES = 3;
const dirsOf = (path) => {
  const parts = path.split("/");
  return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join("/"));
};
/** "A/s/x.md" -> "B/s/x.md" is the folder move A -> B. */
function folderPair(from, to) {
  const a = from.split("/"), b = to.split("/");
  let same = 0;
  while (same < a.length - 1 && same < b.length - 1 && a[a.length - 1 - same] === b[b.length - 1 - same]) same++;
  return same ? [a.slice(0, a.length - same).join("/"), b.slice(0, b.length - same).join("/")] : null;
}
async function matches(remote, folder, expected) {
  const files = await remote.listTree(folder);
  return files.length === expected.size && files.every((f) => expected.get(f.path) === f.revision);
}
/** Returns the actions completed by folder commands; anything else is handled file by file. */
async function moveFolders(remote, local, actions) {
  const done = /* @__PURE__ */ new Set(), groups = /* @__PURE__ */ new Map();
  for (const a of actions) {
    const pair = a.kind === "move" && folderPair(a.from, a.path);
    if (!pair) continue;
    const key = JSON.stringify(pair);
    groups.set(key, [...groups.get(key) || [], a]);
  }
  for (const [key, group] of groups) {
    const [from, to] = JSON.parse(key);
    if (group.length < MIN_FILES || to.startsWith(from + "/") || from.startsWith(to + "/")) continue;
    try {
      if (await local.stat(group[0].from) || await remote.hasFolder(to)) continue;
      if (!await matches(remote, from, new Map(group.map((a) => [a.from, a.remote.revision])))) continue;
      await remote.moveFolder(from, to);
      group.forEach((a) => done.add(a));
    } catch {
    }
  }
  return done;
}
async function trashFolders(remote, local, actions) {
  const done = /* @__PURE__ */ new Set();
  const gone = new Map(actions.filter((a) => a.kind === "trashRemote").map((a) => [a.path, a]));
  if (gone.size < MIN_FILES) return done;
  const counts = /* @__PURE__ */ new Map();
  for (const path of gone.keys()) for (const dir of dirsOf(path)) counts.set(dir, (counts.get(dir) || 0) + 1);
  const candidates = [...counts].filter(([, n]) => n >= MIN_FILES).map(([d]) => d).sort((a, b) => a.length - b.length);
  for (const dir of candidates) {
    const inside = [...gone.values()].filter((a) => a.path.startsWith(dir + "/") && !done.has(a));
    if (inside.length < MIN_FILES) continue;
    try {
      if (await local.hasFolder(dir)) continue;
      if (!await matches(remote, dir, new Map(inside.map((a) => [a.path, a.remote.revision])))) continue;
      await remote.trashFolder(dir);
      inside.forEach((a) => done.add(a));
    } catch {
    }
  }
  return done;
}
export { folderPair, moveFolders, trashFolders };
