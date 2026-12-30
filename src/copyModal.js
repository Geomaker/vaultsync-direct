/* Copy and merge: choose a way, optionally check what would change, then run it. Nothing is counted on opening. */
import * as obsidian from "obsidian";
import { Job, Cancelled } from "./job.js";
import { ChoiceModal } from "./modals.js";
import { translateError } from "./errors.js";
const WAYS = [["merge", "setupMerge"], ["download", "setupDown"], ["downloadMirror", "setupDownMirror"], ["upload", "setupUp"], ["uploadMirror", "setupUpMirror"]];
class CopyModal extends obsidian.Modal {
  constructor(app, plugin) {
    super(app);
    this.plugin = plugin;
    this.count = null;
    this.job = null;
  }
  ask() {
    return new Promise((resolve) => {
      this.finish = resolve;
      this.open();
      this.menu();
    });
  }
  onClose() {
    this.job?.cancel();
    this.contentEl.empty();
    this.finish?.();
    this.finish = void 0;
  }
  screen(title) {
    this.contentEl.empty();
    this.modalEl?.addClass("vaultsync-modal");
    this.contentEl.createEl("h3", { text: title });
  }
  text(value, cls = "") {
    return this.contentEl.createEl("p", { text: value, cls });
  }
  button(box, label, run, cls = "", disabled = false) {
    const el = box.createEl("button", { text: label, cls });
    el.disabled = disabled;
    el.addEventListener("click", run);
    return el;
  }
  box() {
    return this.contentEl.createDiv({ cls: "vaultsync-choices" });
  }
  notes(key) {
    const t = this.plugin.t;
    if (this.count) return t(key + "Note_" + (this.count.cloud ? "part" : "empty"));
    return t("ifCloudHas") + " " + t(key + "Note_part") + " " + t("ifCloudEmpty") + " " + t(key + "Note_empty");
  }
  menu() {
    const p = this.plugin, t = p.t, again = p.settings.initialized;
    this.job = null;
    this.screen(t("setupTitle"));
    this.text(t("setupFolder", { folder: p.folderName }));
    if (this.count) this.text(t("setupCounts", this.count));
    else {
      this.text(t("countWarning"), "vaultsync-note");
      const count = this.box();
      count.addClass?.("vaultsync-count");
      this.button(count, t("countFiles"), () => this.countFiles());
    }
    const list = this.box();
    for (const [way, key] of WAYS) {
      const impossible = !!this.count && (way === "downloadMirror" && !this.count.cloud || way === "uploadMirror" && !this.count.local);
      this.button(list, t(key), () => this.way(way, key), way === "merge" ? "mod-cta" : "", impossible);
      list.createEl("p", { text: this.notes(key) + (again && way.endsWith("Mirror") ? " " + t("mirrorAgain") : ""), cls: "vaultsync-note" });
    }
    this.button(list, t("changeFolder"), async () => {
      await p.chooseFolder();
      this.count = null;
      this.menu();
    });
    this.button(list, t("close"), () => this.close());
    list.createEl("p", { text: t("setupLaterNote"), cls: "vaultsync-note" });
  }
  /** Run a stoppable task with a progress line; returns undefined when stopped or failed. */
  async working(title, describe, task, onStop) {
    const t = this.plugin.t;
    this.screen(title);
    const line = this.text(describe({ local: 0, cloud: 0, folders: 0, done: 0, total: 0 }), "vaultsync-progress");
    const job = this.job = new Job((found) => line.setText?.(describe(found)));
    this.button(this.box(), t("stopButton"), () => {
      job.cancel();
      onStop();
    }, "mod-warning");
    try {
      const result = await task(job);
      return job.cancelled ? void 0 : result;
    } catch (error) {
      if (job.cancelled || error instanceof Cancelled) return void 0;
      new obsidian.Notice("VaultSync: " + translateError(this.plugin.locale, error.message), 1e4);
      onStop();
      return void 0;
    }
  }
  async countFiles() {
    const t = this.plugin.t;
    const count = await this.working(t("countFiles"), (f) => t("counting", f), (job) => this.plugin.countSides(job), () => this.menu());
    if (!count) return;
    this.count = count;
    this.menu();
  }
  way(way, key) {
    const t = this.plugin.t;
    this.screen(t(key));
    this.text(this.notes(key), "vaultsync-note");
    this.text(t("checkWarning"));
    const list = this.box();
    this.button(list, t("checkChanges"), () => this.verify(way, key), "mod-cta");
    this.button(list, t("runUnchecked"), () => this.unchecked(way, key), way.endsWith("Mirror") ? "mod-warning" : "");
    this.button(list, t("back"), () => this.menu());
    this.button(list, t("cancel"), () => this.close());
  }
  prepare(way, job) {
    return way === "merge" ? this.plugin.mergePreview(job) : this.plugin.prepareCopy(way.startsWith("download") ? "download" : "upload", way.endsWith("Mirror"), job);
  }
  async verify(way, key) {
    const t = this.plugin.t;
    const prepared = await this.working(t("checkChanges"), (f) => t("counting", f), (job) => this.prepare(way, job), () => this.way(way, key));
    if (!prepared) return;
    this.screen(t(key));
    this.text(prepared.summary);
    this.contentEl.createEl("pre", { cls: "vaultsync-preview", text: prepared.lines.slice(0, 300).join("\n") || t("dryRunNothing") });
    const list = this.box();
    this.button(list, t("run"), () => this.execute(way, key, prepared), "mod-cta");
    this.button(list, t("back"), () => this.way(way, key));
    this.button(list, t("cancel"), () => this.close());
  }
  /** Running blind is allowed, but only after being told what is at stake. */
  async unchecked(way, key) {
    const p = this.plugin, t = p.t, mirror = way.endsWith("Mirror");
    const warnings = [t(mirror ? "uncheckedMirror" : "uncheckedCopy")];
    if (way.startsWith("upload")) warnings.push(t("cloudNotKept"));
    if (way === "uploadMirror" && p.cloud.permanentDelete) warnings.push(t("davDelete"));
    const yes = await new ChoiceModal(this.app).ask(t(key), [
      { label: t(mirror ? "deleteAndContinue" : "continueButton"), value: true, cls: mirror ? "mod-warning" : "mod-cta" },
      { label: t("cancel"), value: false }
    ], warnings);
    if (yes !== true) return;
    p.log.add("unchecked", { way: t(key) });
    if (way === "merge") return this.execute(way, key, null);
    const prepared = await this.working(t(key), (f) => t("counting", f), (job) => this.prepare(way, job), () => this.way(way, key));
    if (prepared) await this.execute(way, key, prepared);
  }
  async execute(way, key, prepared) {
    const p = this.plugin, t = p.t;
    if (way === "merge") {
      this.close();
      return p.runMerge();
    }
    let stopped = false;
    const done = await this.working(t(key), (f) => t("copying", f), (job) => p.runPrepared(prepared, job), () => stopped = true);
    if (stopped) new obsidian.Notice("VaultSync: " + t("copyStopped"), 1e4);
    this.close();
    if (done && !p.settings.syncEnabled) await p.setSyncEnabled(true);
  }
}
export { CopyModal };
