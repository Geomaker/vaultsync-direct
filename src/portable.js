import { CLOUDS } from "./clouds/index.js";
import { validProfile } from "./profiles.js";
/* Settings that may move between devices. Secrets, history and device identity never do. */
const ICONS = ["arrow-left-right", "refresh-cw", "refresh-ccw", "repeat", "cloud", "folders", "hard-drive", "server"];
const APP = "vaultsync-direct";
const BOOL = ["statusCompact", "ribbonSync", "ribbonFull", "notifyOnSuccess", "notifyFileNames", "mobileProgressAuto", "wifiOnly", "journal", "fullOnStart", "cloudCopies", "flushOnHide", "backups", "logHideNames"];
const NUMBERS = { massDeletePercent: [1, 100], massDeleteCount: [1, 1e6], maxFileMB: [0, 1e6], cloudCopyDays: [1, 3650], maxRequests: [0, 16], startDelay: [0, 600], editInterval: [0, 600], resumeDelay: [0, 600], minAway: [0, 3600], flushDelay: [0, 60], backupDays: [1, 3650], backupMB: [1, 1e6] };
const CHOICES = { language: ["auto", "en", "ru"], cloud: Object.keys(CLOUDS), cloudMode: ["parallel", "turns", "single"], conflictPolicy: ["both", "newer", "local", "remote", "ask"], idleIcon: ICONS, ribbonSyncIcon: ICONS, ribbonFullIcon: ICONS };
function exportSettings(s) {
  const out = {};
  for (const key of [...BOOL, ...Object.keys(NUMBERS), ...Object.keys(CHOICES), "statusLabel", "exclude"]) out[key] = s[key];
  out.profiles = s.profiles;
  out.schedule = { custom: s.schedule.custom, profile: s.schedule.profile, editDelayMs: s.schedule.editDelayMs, pollIntervalMs: s.schedule.pollIntervalMs, fullIntervalMs: s.schedule.fullIntervalMs };
  out.chunked = s.chunked;
  for (const cloud of Object.values(CLOUDS)) Object.assign(out, cloud.portable(s));
  return JSON.stringify({ app: APP, settings: out }, null, 2);
}
/** Keeps only known keys with valid values. */
function parseSettings(text) {
  const data = JSON.parse(text);
  if (data?.app !== APP || !data.settings || typeof data.settings !== "object") throw new Error("Not VaultSync settings.");
  const from = data.settings, out = {};
  for (const key of BOOL) if (typeof from[key] === "boolean") out[key] = from[key];
  for (const [key, [min, max]] of Object.entries(NUMBERS)) if (Number.isFinite(from[key]) && from[key] >= min && from[key] <= max) out[key] = from[key];
  for (const [key, values] of Object.entries(CHOICES)) if (values.includes(from[key])) out[key] = from[key];
  if (typeof from.statusLabel === "string") out.statusLabel = from.statusLabel.slice(0, 30);
  if (Array.isArray(from.exclude) && from.exclude.every((x) => typeof x === "string")) out.exclude = from.exclude;
  if (Array.isArray(from.profiles) && from.profiles.every(validProfile)) out.profiles = from.profiles;
  const plan = from.schedule;
  if (plan && ["automatic", "economy", "manual"].includes(plan.profile)) {
    out.schedule = { profile: plan.profile };
    if (typeof plan.custom === "string") out.schedule.custom = plan.custom;
    for (const key of ["editDelayMs", "pollIntervalMs", "fullIntervalMs"]) if (Number.isFinite(plan[key]) && plan[key] >= 1e3) out.schedule[key] = plan[key];
  }
  if (from.chunked && Object.values(from.chunked).every((v) => typeof v === "boolean")) out.chunked = from.chunked;
  for (const cloud of Object.values(CLOUDS)) Object.assign(out, cloud.parsePortable(from));
  return out;
}
export { ICONS, exportSettings, parseSettings };
