/* Old cloud versions made by server-side copy: .vaultsync-versions/<path>/<time>__<device>. */
const VERSIONS_DIR = ".vaultsync-versions";
const cleanDevice = (name) => String(name || "device").replace(/[\\/:*?"<>|\x00-\x1f]/g, "-").slice(0, 40) || "device";
const versionPath = (path, device, now = Date.now()) => `${VERSIONS_DIR}/${path}/${String(now).padStart(15, "0")}__${cleanDevice(device)}`;
function parseVersion(full) {
  const cut = full.lastIndexOf("/");
  const match = /^(\d{15})__(.*)$/.exec(full.slice(cut + 1));
  return match ? { id: full, path: full.slice(VERSIONS_DIR.length + 1, cut), time: Number(match[1]), device: match[2] } : null;
}
/** Copies of one file: a single listing. Without a path: the whole tree. */
async function listVersions(store, path) {
  const found = [];
  const walk = async (folder, deep) => {
    for (const item of await store.listFolder(folder, true)) {
      const full = folder + "/" + item.name;
      if (item.type === "dir") {
        if (deep) await walk(full, deep);
      } else {
        const version = parseVersion(full);
        if (version) found.push(version);
      }
    }
  };
  await walk(path ? VERSIONS_DIR + "/" + path : VERSIONS_DIR, !path);
  return found.sort((a, b) => b.time - a.time);
}
async function pruneVersions(store, days) {
  let removed = 0;
  for (const version of await listVersions(store)) {
    if (version.time < Date.now() - days * 864e5) {
      await store.remove(version.id);
      removed++;
    }
  }
  return removed;
}
export { VERSIONS_DIR, versionPath, parseVersion, listVersions, pruneVersions };
