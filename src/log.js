/* Plugin activity log: a bounded local ring buffer, never synchronized. Stores codes, translated when shown. */
import { translate } from "./i18n.js";
import { translateError } from "./errors.js";
const LOG_LIMIT = 500;
const SECRET = /(OAuth|Basic|Bearer)\s+[^\s"']+|((?:token|password|secret|code|key)=)[^&\s]+|(https?:\/\/)[^\s/@]+:[^\s/@]+@|(https:\/\/[^\s?]+)\?\S+/gi;
const clean = (text) => String(text).replace(SECRET, (m, scheme, param, proto, url) => scheme ? scheme + " ***" : param ? param + "***" : proto ? proto : url + "?***");
class ActivityLog {
  constructor(store, hideNames = () => false) {
    this.store = store;
    this.hideNames = hideNames;
    this.entries = [];
    this.tail = Promise.resolve();
  }
  async load() {
    const saved = await this.store.loadMeta("log");
    if (Array.isArray(saved)) this.entries = saved.concat(this.entries).slice(-LOG_LIMIT);
  }
  add(code, data = {}) {
    const entry = { t: Date.now(), code, ...data };
    if (entry.path !== void 0 && this.hideNames()) entry.path = "***";
    if (entry.message !== void 0) entry.message = clean(this.hideNames() ? String(entry.message).replace(/https?:\/\/\S+/g, "***") : entry.message);
    this.entries.push(entry);
    if (this.entries.length > LOG_LIMIT) this.entries.splice(0, this.entries.length - LOG_LIMIT);
  }
  /** Logging must never break synchronization. */
  save() {
    this.tail = this.tail.then(() => this.store.saveMeta("log", this.entries.slice())).catch(() => void 0);
    return this.tail;
  }
  clear() {
    this.entries = [];
    return this.save();
  }
  text(locale) {
    return this.entries.map((e) => {
      const time = (v) => v ? new Date(v).toLocaleString(locale) : "?";
      const vars = e.code === "conflict" ? { ...e, why: translate(locale, "reason_" + e.reason), result: translate(locale, "outcome_" + e.outcome), localTime: time(e.localTime), remoteTime: time(e.remoteTime) } : { ...e, ...e.code === "walk" ? { why: e.reason ? ": " + translate(locale, "walk_" + e.reason) : "" } : {}, ...e.code === "start" && e.reasons ? {
        after: e.after === void 0 ? "" : translate(locale, "afterSave", { seconds: e.after }),
        reasons: String(e.reasons).split(",").map((r) => translate(locale, "why_" + r.trim())).join(", "),
        source: translate(locale, "from_" + (e.source || "timer"))
      } : {}, action: e.action ? translate(locale, e.action) : "", message: e.message ? translateError(locale, e.message) : "" };
      return new Date(e.t).toLocaleString(locale) + "  " + translate(locale, "log_" + e.code, vars);
    }).join("\n");
  }
}
export { LOG_LIMIT, ActivityLog, clean };
