/* Status bar, progress and notifications. */
import * as obsidian from "obsidian";
import { translateError } from "./errors.js";
const REPEAT_MS = 10 * 6e4, STALL_MS = 9e4, LIST_MAX = 8;
const MARKS = { upload: "\u2B06", download: "\u2B07", trashLocal: "\u2715", trashRemote: "\u2715", move: "\u2192", compare: "\u26A0" };
const BLOCKED = ["notConnected", "unlockRequired", "encryptedDetected", "confirmationRequired", "queueFailed", "offline"];
const isNetwork = (message) => /network request failed|download failed/i.test(message || "");
const SPIN = ["\u25D0", "\u25D3", "\u25D1", "\u25D2"], RUNNER = ["\u25B0\u25B1\u25B1", "\u25B1\u25B0\u25B1", "\u25B1\u25B1\u25B0", "\u25B1\u25B0\u25B1"];
const progressBar = (pct) => "\u25B0".repeat(Math.round(pct / 20)) + "\u25B1".repeat(5 - Math.round(pct / 20));
class StatusUI {
  constructor(plugin) {
    this.plugin = plugin;
    this.running = false;
    this.noticed = /* @__PURE__ */ new Map();
    this.down = false;
  }
  mount() {
    const p = this.plugin;
    if (obsidian.Platform.isMobile) return;
    this.el = p.addStatusBarItem();
    this.el.addClass?.("vaultsync-status");
    if (!this.el.createSpan) return;
    this.icon = this.el.createSpan({ cls: "vaultsync-status-icon" });
    this.text = this.el.createSpan({ cls: "vaultsync-status-text" });
    this.el.addEventListener("click", () => this.running ? p.showLog() : p.requestSync("manual"));
  }
  get name() {
    return this.plugin.settings.statusLabel?.trim() || "VaultSync";
  }
  begin(manual, kind) {
    this.setupNotice?.hide();
    this.setupNotice = null;
    this.running = true;
    this.manual = manual;
    this.kind = kind;
    this.startedAt = this.activityAt = Date.now();
    this.total = this.done = 0;
    this.partPercent = null;
    this.files = [];
    this.frame = 0;
    this.ticker = window.setInterval(() => this.tick(), 300);
    this.render();
  }
  plan(total) {
    this.total += total;
    this.activity();
  }
  /** Percent of the large file being sent in parts. */
  part(percent) {
    this.partPercent = percent;
    this.activity();
  }
  action(a) {
    this.partPercent = null;
    this.done++;
    this.files.push((MARKS[a.kind] || "") + " " + a.path);
    this.activity();
  }
  activity() {
    this.activityAt = Date.now();
    this.stalled?.hide();
    this.stalled = null;
    this.render();
  }
  tick() {
    this.frame++;
    this.render();
    if (!this.running || this.stalled || Date.now() - this.activityAt < STALL_MS) return;
    this.stalled = this.fragment([this.plugin.t("stalled")], 0, this.plugin.t("stop"), () => this.plugin.cancelSync());
    this.plugin.log?.add("stalled");
  }
  finish(error) {
    const p = this.plugin, t = p.t;
    this.running = false;
    window.clearInterval(this.ticker);
    this.stalled?.hide();
    this.stalled = null;
    this.render();
    if (p.cancelled) {
      this.notice(t("stopped"));
      return;
    }
    const failure = error?.message || (p.statusKey === "pendingErrors" ? p.lastErrors?.[0]?.message : "");
    if (failure && !p.settings.initialized) {
      this.showSetupError(translateError(p.locale, failure));
      return;
    }
    if (failure) {
      const network = isNetwork(failure);
      const key = network ? "network" : failure;
      this.down || (this.down = network);
      if (this.manual || Date.now() - (this.noticed.get(key) || 0) >= REPEAT_MS) {
        this.noticed.set(key, Date.now());
        this.notice(network ? t("serverDown") : translateError(p.locale, failure), 1e4);
      }
      return;
    }
    if (p.statusKey !== "synced") {
      if (this.manual && BLOCKED.includes(p.statusKey)) this.notice(p.status, 1e4);
      return;
    }
    if (this.down) {
      this.down = false;
      this.noticed.delete("network");
      this.notice(t("serverBack"), 4e3);
    }
    const seconds = Math.round((Date.now() - this.startedAt) / 1e3);
    if (p.settings.notifyFileNames && this.files.length) {
      const more = this.files.length - LIST_MAX;
      this.fragment([p.t("filesDone", { count: this.files.length }), ...this.files.slice(0, LIST_MAX), ...more > 0 ? [t("andMore", { count: more })] : []], 8e3);
    } else if (this.manual || p.settings.notifyOnSuccess) this.notice(t("syncDone", { seconds }));
  }
  showSetupError(reason) {
    const p = this.plugin, t = p.t;
    this.setupNotice?.hide();
    const lines = [t("setupFailed"), reason];
    if (typeof createFragment !== "function") {
      this.setupNotice = this.notice(lines.join("\n"), 0);
      return;
    }
    const content = createFragment((f) => {
      lines.forEach((line, i) => f.createDiv({ text: i ? line : "VaultSync: " + line }));
      const bar = f.createDiv({ cls: "vaultsync-actions" });
      bar.createEl("button", { text: t("retry"), cls: "mod-cta" }).addEventListener("click", () => p.requestSync("full"));
      bar.createEl("button", { text: t("showLog") }).addEventListener("click", () => p.showLog());
    });
    this.setupNotice = new obsidian.Notice(content, 0);
  }
  notice(message, timeout) {
    return new obsidian.Notice("VaultSync: " + message, timeout);
  }
  fragment(lines, timeout, button, onClick) {
    if (typeof createFragment !== "function") return this.notice(lines.join("\n"), timeout);
    let notice = null;
    const content = createFragment((f) => {
      lines.forEach((line, i) => f.createDiv({ text: i ? line : "VaultSync: " + line }));
      if (button) f.createEl("button", { text: button, cls: "mod-warning" }).addEventListener("click", () => {
        notice?.hide();
        onClick();
      });
    });
    notice = new obsidian.Notice(content, timeout);
    return notice;
  }
  /** Returns the label and tooltip for the current state. */
  describe() {
    const p = this.plugin, t = p.t, last = p.settings.lastSync;
    const unsent = (p.pendingCount ? " \u00B7 " + t("unsent", { count: p.pendingCount }) : "") + (p.conflictCount ? " \u00B7 " + t("waiting_conflicts", { count: p.conflictCount }) : "");
    const time = last ? new Date(last).toLocaleTimeString(p.locale, { hour: "2-digit", minute: "2-digit" }) : "";
    if (this.running) {
      const pct = this.total ? Math.min(100, Math.round(this.done / this.total * 100)) : null;
      /* One file has no steps to show, so a moving segment tells that work goes on. */
      const runner = RUNNER[this.frame % RUNNER.length];
      const progress = pct === null ? `${runner} ${t("seconds", { count: Math.floor((Date.now() - this.startedAt) / 1e3) })}` : this.total === 1 ? `${runner} ${this.done}/1` : `${progressBar(pct)} ${pct}% (${this.done}/${this.total})`;
      const part = this.partPercent === null || this.partPercent === void 0 ? "" : ` \u2191${this.partPercent}%`;
      const spin = obsidian.Platform.isMobile ? SPIN[this.frame % SPIN.length] + " " : "";
      return { state: "running", icon: "refresh-cw", label: `${spin}${this.name} ${t(this.kind)} ${progress}${part}`, tip: t("tipRunning") };
    }
    if (p.settings.syncEnabled && ["syncFailed", "pendingErrors", "queueFailed"].includes(p.statusKey)) {
      const message = p.lastErrors?.[0]?.message;
      return { state: "error", icon: "alert-triangle", label: `${this.name}: ${this.down ? t("offline") : t("errorShort")}${unsent}`, tip: (message ? translateError(p.locale, message) : p.status) + "\n" + t("tipRetry") };
    }
    const calm = p.settings.syncEnabled && ["synced", "waiting", "connected", "enabled"].includes(p.statusKey);
    const label = calm ? this.name + (time ? " \u2713 " + time : "") : `${this.name}: ${p.status}`;
    return { state: "idle", icon: p.settings.idleIcon || "arrow-left-right", label: label + unsent, tip: (last ? t("tipLast", { date: new Date(last).toLocaleString(p.locale) }) + "\n" : "") + t("tipSync") };
  }
  render() {
    const p = this.plugin;
    if (!p.settings) return;
    const view = this.describe();
    for (const el of p.ribbons || []) el.toggleClass?.("vaultsync-spin", this.running);
    if (obsidian.Platform.isMobile) {
      if (this.running && (this.manual || p.settings.mobileProgressAuto)) {
        if (!this.progress) this.progress = this.notice(view.label, 0);
        else this.progress.setMessage?.(view.label);
      } else {
        this.progress?.hide();
        this.progress = null;
      }
    }
    if (!this.el) return;
    if (!this.text) return this.el.setText(view.label);
    this.el.toggleClass("is-running", view.state === "running");
    this.el.toggleClass("is-error", view.state === "error");
    if (view.icon !== this.shownIcon) {
      obsidian.setIcon(this.icon, view.icon);
      this.shownIcon = view.icon;
    }
    const compact = p.settings.statusCompact && !this.running;
    this.text.setText(compact ? "" : view.label);
    this.el.setAttribute("aria-label", compact ? view.label + "\n" + view.tip : view.tip);
    this.el.setAttribute("data-tooltip-position", "top");
  }
}
export { StatusUI, progressBar, isNetwork };
