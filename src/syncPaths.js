/*
 * Exclusion rules, not case-sensitive:
 *   name or *.tmp      a file or folder with this name at any level
 *   folder/file        a path from the vault root
 *   /name              only in the vault root
 * "*" and "?" stay inside one name, "**" crosses folders. A matched folder includes its contents.
 */
const ALWAYS_EXCLUDED = [".obsidian", ".*", ".vaultsync-journal", ".vaultsync-versions", "vaultsync-settings.json"];
const SETTINGS_FILE = "vaultsync-settings.json";
const DEFAULT_EXCLUDE = ["Thumbs.db", "desktop.ini", "~$*"];
const compiled = /* @__PURE__ */ new Map();
function compile(rule) {
  let found = compiled.get(rule);
  if (found !== void 0) return found;
  const body = rule.trim().replace(/\/+$/, "");
  const rooted = body.startsWith("/") || body.includes("/");
  const source = body.replace(/^\/+/, "").split(/(\*\*|\*|\?)/).map((part) => part === "**" ? ".*" : part === "*" ? "[^/]*" : part === "?" ? "[^/]" : part.replace(/[.+^${}()|[\]\\]/g, "\\$&")).join("");
  found = source ? new RegExp((rooted ? "^" : "(^|/)") + source + "($|/)", "i") : null;
  compiled.set(rule, found);
  return found;
}
function matches(path, rule) {
  return !!compile(rule)?.test(path);
}
function shouldSyncPath(path, rules = {}) {
  const parts = path.split("/");
  if (!path || path.includes("\\") || parts.some((p) => !p || p === "." || p === "..")) return false;
  /* Each device keeps its own settings file. */
  if (path.toLowerCase() === SETTINGS_FILE) return false;
  if (rules.exclude?.some((rule) => matches(path, rule))) return false;
  if (rules.include?.some((rule) => matches(path, rule))) return true;
  return !parts.some((p) => p.startsWith("."));
}

export { SETTINGS_FILE, ALWAYS_EXCLUDED, DEFAULT_EXCLUDE, matches, shouldSyncPath };
