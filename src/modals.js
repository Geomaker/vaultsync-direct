import * as obsidian from "obsidian";
/** Activity log: newest entries first. */
class LogModal extends obsidian.Modal {
  constructor(app, plugin) {
    super(app);
    this.plugin = plugin;
  }
  onOpen() {
    this.render();
  }
  render() {
    const p = this.plugin, t = p.t;
    this.contentEl.empty();
    const bar = this.contentEl.createDiv({ cls: "vaultsync-actions" });
    const button = (name, run, cls = "") => bar.createEl("button", { text: t(name), cls }).addEventListener("click", run);
    button("close", () => this.close(), "mod-cta");
    button("copy", async () => {
      await navigator.clipboard.writeText(p.log.text(p.locale));
      new obsidian.Notice(t("copied"));
    });
    button(this.confirming ? "clearSure" : "clear", async () => {
      if (!this.confirming) this.confirming = true;
      else {
        this.confirming = false;
        await p.log.clear();
      }
      this.render();
    }, this.confirming ? "mod-warning" : "");
    this.contentEl.createEl("pre", { cls: "vaultsync-preview", text: p.log.text(p.locale).split("\n").reverse().join("\n") || "\u2014" });
  }
  onClose() {
    this.confirming = false;
    this.contentEl.empty();
  }
}
/** A short list of choices; resolves with the chosen value or null. */
class ChoiceModal extends obsidian.Modal {
  ask(title, choices, intro = []) {
    return new Promise((resolve) => {
      this.finish = resolve;
      this.open();
      this.modalEl?.addClass("vaultsync-modal");
      this.contentEl.createEl("h3", { text: title });
      for (const line of intro) this.contentEl.createEl("p", { text: line });
      const box = this.contentEl.createDiv({ cls: "vaultsync-choices" });
      for (const choice of choices) {
        const button = box.createEl("button", { text: choice.label, cls: choice.cls || "" });
        if (choice.disabled) button.disabled = true;
        button.addEventListener("click", () => {
          this.finish?.(choice.value);
          this.finish = void 0;
          this.close();
        });
        if (choice.note) box.createEl("p", { text: choice.note, cls: "vaultsync-note" });
      }
    });
  }
  onClose() {
    this.finish?.(null);
    this.finish = void 0;
    this.contentEl.empty();
  }
}
/** Ask for a short name; resolves with it or null. */
class NameModal extends obsidian.Modal {
  ask(title, value, ok, cancel) {
    return new Promise((resolve) => {
      this.finish = resolve;
      this.open();
      this.modalEl?.addClass("vaultsync-modal");
      this.contentEl.createEl("h3", { text: title });
      const input = this.contentEl.createEl("input", { cls: "vaultsync-search", attr: { type: "text", maxlength: "30" } });
      input.value = value;
      const done = (result) => {
        this.finish?.(result);
        this.finish = void 0;
        this.close();
      };
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") done(input.value.trim() || null);
      });
      const bar = this.contentEl.createDiv({ cls: "vaultsync-actions" });
      bar.createEl("button", { text: ok, cls: "mod-cta" }).addEventListener("click", () => done(input.value.trim() || null));
      bar.createEl("button", { text: cancel }).addEventListener("click", () => done(null));
      input.focus();
    });
  }
  onClose() {
    this.finish?.(null);
    this.finish = void 0;
    this.contentEl.empty();
  }
}
var ConfirmModal = class extends obsidian.Modal {
  constructor(app, t) {
    super(app);
    this.t = t;
    this.message = "";
  }
  ask(message) {
    return new Promise((resolve) => {
      this.finish = resolve;
      this.open();
      this.message = message;
      this.render();
    });
  }
  render() {
    this.contentEl.empty();
    this.modalEl?.addClass("vaultsync-modal");
    this.contentEl.createEl("pre", { text: this.message, cls: "vaultsync-preview" });
    new obsidian.Setting(this.contentEl).addButton((b) => b.setButtonText(this.t("cancel")).onClick(() => this.close())).addButton((b) => b.setButtonText(this.t("confirm")).setCta().onClick(() => {
      this.finish?.(true);
      this.finish = void 0;
      this.close();
    }));
  }
  onClose() {
    this.finish?.(false);
    this.finish = void 0;
    this.contentEl.empty();
  }
};
/** Files changed on both sides, waiting for an answer. */
class ConflictModal extends obsidian.Modal {
  constructor(app, plugin) {
    super(app);
    this.plugin = plugin;
    this.answered = /* @__PURE__ */ new Set();
  }
  onOpen() {
    this.render();
  }
  render() {
    const p = this.plugin, t = p.t;
    const left = Object.values(p.settings.pending || {}).filter((c) => !this.answered.has(c.path));
    if (!left.length) return this.close();
    this.contentEl.empty();
    this.modalEl?.addClass("vaultsync-modal");
    this.contentEl.createEl("h3", { text: t("conflictTitle", { count: left.length }) });
    const c = left[0];
    const when = (v) => v ? new Date(v).toLocaleString(p.locale) : "?";
    this.contentEl.createEl("p", { text: c.path, cls: "vaultsync-preview" });
    this.contentEl.createEl("p", { text: t("conflictMine", { size: c.localSize, time: when(c.localTime) }) });
    this.contentEl.createEl("p", { text: t("conflictCloud", { size: c.remoteSize, time: when(c.remoteTime) }) });
    const bar = this.contentEl.createDiv({ cls: "vaultsync-actions" });
    for (const [label, choice] of [["keepMine", "local"], ["takeCloud", "remote"], ["keepBoth", "both"], ["decideLater", null]]) bar.createEl("button", { text: t(label) }).addEventListener("click", () => {
      this.answered.add(c.path);
      if (choice) p.decide(c.path, choice);
      this.render();
    });
  }
  onClose() {
    this.contentEl.empty();
    void this.plugin.applyDecisions();
  }
}
/** Where the exported settings are, and ways to hand them on. */
class ExportModal extends obsidian.Modal {
  constructor(app, plugin, path, content) {
    super(app);
    this.plugin = plugin;
    this.path = path;
    this.content = content;
  }
  onOpen() {
    const t = this.plugin.t;
    this.modalEl?.addClass("vaultsync-modal");
    this.contentEl.createEl("h3", { text: t("exportDone") });
    this.contentEl.createEl("pre", { cls: "vaultsync-preview", text: this.path });
    this.contentEl.createEl("p", { text: t("exportHint"), cls: "vaultsync-note" });
    const bar = this.contentEl.createDiv({ cls: "vaultsync-actions" });
    const button = (name, run, cls = "") => bar.createEl("button", { text: t(name), cls }).addEventListener("click", run);
    button("copyPath", async () => {
      await navigator.clipboard.writeText(this.path);
      new obsidian.Notice(t("copied"));
    });
    /* Shown only where the system can share a file. */
    const file = typeof File === "function" ? new File([this.content], "vaultsync-settings.json", { type: "application/json" }) : null;
    if (file && navigator.canShare?.({ files: [file] })) button("share", () => void navigator.share({ files: [file] }).catch(() => void 0));
    button("close", () => this.close(), "mod-cta");
  }
  onClose() {
    this.contentEl.empty();
  }
}
/** Walk the cloud folders, pick one or name a new one. Resolves with a relative path or null. */
class FolderModal extends obsidian.Modal {
  constructor(app, t, browse, create) {
    super(app);
    this.t = t;
    this.browse = browse;
    this.create = create;
  }
  ask(path) {
    return new Promise((resolve) => {
      this.finish = resolve;
      this.path = path;
      this.open();
      void this.render();
    });
  }
  done(value) {
    this.finish?.(value);
    this.finish = void 0;
    this.close();
  }
  async render() {
    const path = this.path;
    let found = { folders: [], files: 0 }, error = "";
    try {
      found = await this.browse(path);
    } catch (e) {
      error = e.message;
    }
    if (path !== this.path) return;
    this.contentEl.empty();
    this.modalEl?.addClass("vaultsync-modal");
    this.contentEl.createEl("h3", { text: this.t("chooseFolder") });
    this.contentEl.createEl("p", { text: "/" + path, cls: "vaultsync-preview" });
    this.contentEl.createEl("p", { text: error ? this.t("folderListFailed") + " " + error : this.t("folderContains", { files: found.files, folders: found.folders.length }) });
    const button = (box, text, run, cls = "") => box.createEl("button", { text, cls }).addEventListener("click", run);
    const bar = this.contentEl.createDiv({ cls: "vaultsync-actions" });
    button(bar, this.t("useFolder"), () => this.done(path), "mod-cta");
    button(bar, this.t("cancel"), () => this.done(null));
    const input = this.contentEl.createEl("input", { cls: "vaultsync-search", attr: { type: "text", placeholder: this.t("newFolderName") } });
    button(this.contentEl.createDiv({ cls: "vaultsync-actions" }), this.t("createFolder"), async () => {
      try {
        this.path = await this.create(path, input.value.trim());
        await this.render();
      } catch (e) {
        new obsidian.Notice("VaultSync: " + this.t(e.message === "Invalid folder name." ? "badFolderName" : e.message === "A folder with this name already exists." ? "folderExists" : "createFolderFailed"));
      }
    });
    const list = this.contentEl.createDiv({ cls: "vaultsync-choices vaultsync-folders" });
    const go = (next) => {
      this.path = next;
      void this.render();
    };
    if (path) button(list, "\u2191 ..", () => go(path.split("/").slice(0, -1).join("/")));
    for (const name of found.folders.sort()) button(list, "\u{1F4C1} " + name, () => go(path ? path + "/" + name : name));
  }
  onClose() {
    this.finish?.(null);
    this.finish = void 0;
    this.contentEl.empty();
  }
}
/** Selectable text with copy, refresh and close. */
class TextListModal extends obsidian.Modal {
  constructor(app, t, title, load) {
    super(app);
    this.t = t;
    this.title = title;
    this.load = load;
  }
  onOpen() {
    return this.render();
  }
  async render() {
    this.contentEl.empty();
    this.contentEl.createEl("p", { text: this.t("loading") });
    let text;
    try {
      text = await this.load();
    } catch (error) {
      text = error.message;
    }
    this.contentEl.empty();
    this.modalEl?.addClass("vaultsync-modal");
    this.contentEl.createEl("h3", { text: this.title });
    const bar = this.contentEl.createDiv({ cls: "vaultsync-actions" });
    const button = (name, run, cls = "") => bar.createEl("button", { text: this.t(name), cls }).addEventListener("click", run);
    button("copy", async () => {
      await navigator.clipboard.writeText(text);
      new obsidian.Notice(this.t("copied"));
    });
    button("refresh", () => void this.render());
    button("close", () => this.close(), "mod-cta");
    this.contentEl.createEl("pre", { cls: "vaultsync-preview", text });
  }
  onClose() {
    this.contentEl.empty();
  }
}
export { ExportModal, ConflictModal, FolderModal, TextListModal, ConfirmModal, NameModal, LogModal, ChoiceModal };
