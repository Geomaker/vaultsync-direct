import * as obsidian from "obsidian";
import { CLOUDS, cloudTitle } from "./clouds/index.js";
import {TextModal, ListModal} from "./main.js";
import { translateError } from "./errors.js";
import { current, selected, scheduleFor, createProfile, resetProfile, deleteProfile, setInterval_ } from "./profiles.js";
import { NameModal, ConfirmModal } from "./modals.js";
import { ALWAYS_EXCLUDED } from "./syncPaths.js";
import { ICONS } from "./portable.js";
var VaultSyncSettingsTab = class extends obsidian.PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
    this.vsQuery = "";
  }
  refreshStatus() {
    if (this.statusEl) this.statusEl.setText(this.plugin.status);
    if (this.lastSyncEl) this.lastSyncEl.setText(this.plugin.t("lastSync") + ": " + this.plugin.lastSyncText);
  }
  async showBackups() {
    const p = this.plugin;
    const items = (await p.backups.list()).filter((e) => e.path);
    const chosen = await new ListModal(p.app, p.t).ask(items.slice(0, 100).map((e) => ({ label: new Date(e.time).toLocaleString(p.locale) + " — " + e.path, value: e })));
    if (!chosen) return;
    try {
      await p.restoreBackup(chosen);
      new obsidian.Notice(p.t("restored"));
    } catch (error) {
      new obsidian.Notice(translateError(p.locale, error.message));
    }
  }
  /** Text is applied when editing ends. A returned string is an error key and restores the old value. */
  vsField(setting, value, commit, area = false) {
    const add = (input) => {
      let saved = String(value);
      input.setValue(saved);
      const box = input.inputEl;
      if (area) box.rows = 6;
      box.addEventListener("change", async () => {
        const error = await commit(box.value);
        if (error) {
          new obsidian.Notice(this.plugin.t(error));
          box.value = saved;
        } else saved = box.value;
      });
    };
    return area ? setting.addTextArea(add) : setting.addText(add);
  }
  vsRow(el, name, desc) {
    const setting = new obsidian.Setting(el).setName(this.plugin.t(name));
    if (desc) setting.setDesc(this.plugin.t(desc));
    return setting;
  }
  vsToggle(el, name, desc, key, after) {
    const p = this.plugin;
    return this.vsRow(el, name, desc).addToggle((tg) => tg.setValue(!!p.settings[key]).onChange(async (v) => {
      p.settings[key] = v;
      await p.persist();
      after?.();
    }));
  }
  vsNumber(el, name, desc, value, min, max, save) {
    return this.vsField(this.vsRow(el, name, desc), value, async (raw) => {
      const n = Number(raw);
      if (raw.trim() === "" || !Number.isFinite(n) || n < min || n > max) return "badNumber";
      await save(n);
    });
  }
  vsSetting(el, name, desc, key, min, max = 1e6, after) {
    const p = this.plugin;
    return this.vsNumber(el, name, desc, p.settings[key], min, max, async (n) => {
      p.settings[key] = n;
      await p.persist();
      after?.();
    });
  }
  vsIcons(el, name, key, after) {
    const p = this.plugin;
    this.vsRow(el, name).addDropdown((d) => d.addOptions(Object.fromEntries(ICONS.map((i) => [i, p.t("icon_" + i)]))).setValue(p.settings[key]).onChange(async (v) => {
      p.settings[key] = v;
      await p.persist();
      after();
    }));
  }
  vsGroup(el, id) {
    const p = this.plugin;
    const details = el.createEl("details", { cls: "vaultsync-group" });
    details.open = !p.settings.collapsedGroups.includes(id);
    details.createEl("summary", { text: p.t("group_" + id) });
    details.addEventListener("toggle", async () => {
      if (this.vsQuery) return;
      const closed = new Set(p.settings.collapsedGroups);
      details.open ? closed.delete(id) : closed.add(id);
      if (closed.size === p.settings.collapsedGroups.length && [...closed].every((x) => p.settings.collapsedGroups.includes(x))) return;
      p.settings.collapsedGroups = [...closed];
      await p.persist();
    });
    return details.createDiv();
  }
  vsFilter(query) {
    this.vsQuery = query.trim().toLowerCase();
    for (const group of Array.from(this.containerEl.querySelectorAll("details.vaultsync-group"))) {
      let found = 0;
      for (const item of Array.from(group.lastElementChild.children)) {
        const match = !this.vsQuery || item.textContent.toLowerCase().includes(this.vsQuery);
        item.classList.toggle("vaultsync-hidden", !match);
        if (match) found++;
      }
      group.classList.toggle("vaultsync-hidden", !found);
      group.open = this.vsQuery ? true : !this.plugin.settings.collapsedGroups.includes(group.dataset.id);
    }
  }
  /** Open a group and bring a setting into view. */
  vsShow(id, name) {
    const details = this.containerEl.querySelector('details[data-id="' + id + '"]');
    if (!details) return;
    details.open = true;
    for (const item of Array.from(details.lastElementChild.children)) if (item.textContent.includes(name)) return item.scrollIntoView?.({ block: "center" });
  }
  /** Rebuild without losing the scroll position. */
  display() {
    const el = this.containerEl;
    const boxes = [el, el.parentElement].filter(Boolean);
    const positions = boxes.map((b) => b.scrollTop);
    el.empty();
    this.vsBuild(el);
    if (this.vsQuery) this.vsFilter(this.vsQuery);
    /* Rows with several buttons stack on narrow screens. */
    for (const item of Array.from(el.querySelectorAll(".setting-item"))) if (item.querySelectorAll("button").length > 1) item.classList.add("vaultsync-stack");
    boxes.forEach((b, i) => b.scrollTop = positions[i]);
  }
  vsBuild(el) {
    const p = this.plugin, t = p.t, s = p.settings;
    el.addClass("vaultsync-settings");
    p.updateCommands();
    new obsidian.Setting(el).setName("VaultSync Direct " + (p.manifest?.version || "")).setHeading();
    this.statusEl = el.createEl("p", { text: p.status, cls: "vaultsync-status-line", attr: { "aria-live": "polite" } });
    this.lastSyncEl = el.createEl("p", { text: t("lastSync") + ": " + p.lastSyncText, cls: "vaultsync-last-sync" });
    const actions = el.createDiv({ cls: "vaultsync-actions" });
    const action = (name, run, cls = "") => actions.createEl("button", { text: t(name), cls }).addEventListener("click", run);
    action("synchronize", () => p.requestSync("manual"), "mod-cta");
    action("full", () => p.requestSync("full"));
    action("dryRun", () => void p.dryRun());
    const search = el.createEl("input", { cls: "vaultsync-search", attr: { type: "search", placeholder: t("search") } });
    search.value = this.vsQuery;
    search.addEventListener("input", () => this.vsFilter(search.value));
    const group = (id) => {
      const body = this.vsGroup(el, id);
      body.parentElement.dataset.id = id;
      return body;
    };
    const redraw = async () => {
      await p.persist();
      this.display();
    };
    const section = (id, fill) => {
      const body = group(id);
      try {
        fill(body);
      } catch (error) {
        body.createEl("p", { cls: "vaultsync-help", text: t("sectionFailed") + " " + error.message });
        p.log?.add("error", { path: "settings/" + id, message: error.message });
      }
    };
    section("general", (g) => {
      this.vsRow(g, "language").addDropdown((d) => d.addOptions({ auto: t("auto"), en: t("english"), ru: t("russian") }).setValue(s.language).onChange(async (v) => {
        s.language = v;
        p.updateCommands();
        p.applyRibbon();
        await redraw();
      }));
      this.vsField(this.vsRow(g, "device"), s.device, async (v) => {
        s.device = v.trim();
        await p.persist();
      });
    });
    section("cloud", (g) => {
      this.vsRow(g, "enableSync", "enableSyncDesc").addToggle((tg) => tg.setValue(s.syncEnabled).onChange(async (v) => {
        await p.setSyncEnabled(v);
        this.display();
      }));
      this.vsRow(g, "cloud", "cloudDesc").addDropdown((d) => d.addOptions(Object.fromEntries(Object.values(CLOUDS).map((c) => [c.id, cloudTitle(c, t("testMark"))]))).setValue(s.cloud).onChange(async (v) => {
        try {
          if (await new ConfirmModal(p.app, p.t).ask(t("cloudSwitch"))) await p.switchCloud(v);
        } catch (error) {
          new obsidian.Notice("VaultSync: " + translateError(p.locale, error.message), 1e4);
        } finally {
          this.display();
        }
      }));
      const connected = p.isConnected();
      let typed = p.folderName;
      this.vsRow(g, "chooseFolder").setDesc(connected ? p.cloud.displayPath(s) : t("connectFirst")).setClass("vaultsync-wide").addText((input) => {
        input.setValue(p.folderName).setDisabled(!connected);
        input.inputEl.addEventListener("input", () => typed = input.inputEl.value);
      }).addButton((b) => b.setButtonText(t("apply")).setDisabled(!connected).onClick(async () => {
        await p.applyFolder(typed);
        this.display();
      })).addButton((b) => b.setButtonText(t("changeFolder")).setDisabled(!connected).onClick(async () => {
        await p.chooseFolder();
        this.display();
      }));
      const limit = s.maxFileMB ? t("limitNow", { size: s.maxFileMB }) : t("limitNone");
      new obsidian.Setting(g).setName(t("bigFiles")).setDesc(t("limit_" + s.cloud) + " " + t("limitMemory") + " " + limit).addButton((b) => b.setButtonText(t("changeLimit")).onClick(() => this.vsShow("safety", t("maxFile"))));
      const connection = g.createDiv();
      p.cloud.render(this, connection);
      new obsidian.Setting(connection).setName(t("chunked")).setDesc(t(p.cloud.parts === "ready" ? "chunked_" + s.cloud : "chunked_" + p.cloud.parts)).addToggle((tg) => {
        tg.setValue(p.cloud.parts === "ready" && !!s.chunked[s.cloud]).onChange(async (v) => {
          s.chunked = { ...s.chunked, [s.cloud]: v };
          await redraw();
        });
        if (p.cloud.parts !== "ready") tg.setDisabled(true);
      });
      this.vsRow(g, "cloudMode").setDesc(t("cloudModeDesc_" + s.cloudMode) + " " + t("requestsPerNote", { count: p.cloud.requests[s.cloudMode] })).addDropdown((d) => d.addOptions({ parallel: t("modeParallel"), turns: t("modeTurns"), single: t("modeSingle") }).setValue(s.cloudMode).onChange(async (v) => {
        if (s.cloudMode === "single") s.needsFullMark = true;
        s.cloudMode = v;
        p.forceFull = true;
        p.forceReason = "mode";
        p.scanned = false;
        await redraw();
      }));
      if (s.cloudMode === "parallel") this.vsToggle(g, "journal", "journalDesc", "journal");
      this.vsRow(g, "copyMerge", "copyMergeDesc").addButton((b) => b.setButtonText(t("open")).onClick(() => void p.openCopyDialog()));
      this.vsRow(g, "encryption", "encryptionDesc").addButton((b) => b.setButtonText(t("enableEncryption")).onClick(() => void p.enableEncryption())).addButton((b) => b.setButtonText(t("unlock")).onClick(() => void p.unlock())).addButton((b) => b.setButtonText(t("useRecovery")).onClick(() => void p.unlock(true)));
    });
    section("schedule", (g) => {
      const mobile = obsidian.Platform.isMobile, own = current(s);
      const apply = async () => {
        p.scheduler.configure(s.schedule);
        await redraw();
      };
      const names = { automatic: t("automatic"), economy: t("economy"), manual: t("manual") };
      for (const x of s.profiles) names["custom:" + x.id] = x.name;
      this.vsRow(g, "profile", own ? "profileDesc_custom" : "profileDesc_" + s.schedule.profile).addDropdown((d) => d.addOptions(names).setValue(selected(s)).onChange(async (v) => {
        s.schedule = scheduleFor(s, v, mobile);
        await apply();
      }));
      const askName = (value) => new NameModal(p.app).ask(t("profileName"), value, t("save"), t("cancel"));
      this.vsRow(g, "profileActions").addButton((b) => b.setButtonText(t("resetDefault")).onClick(async () => {
        resetProfile(s, mobile);
        await apply();
      })).addButton((b) => b.setButtonText(t("createProfile")).onClick(async () => {
        const name = await askName("");
        if (!name) return;
        createProfile(s, name, mobile);
        await apply();
      }));
      if (own) this.vsRow(g, "ownProfile").addButton((b) => b.setButtonText(t("rename")).onClick(async () => {
        const name = await askName(own.name);
        if (!name) return;
        own.name = name;
        await redraw();
      })).addButton((b) => b.setButtonText(t("delete")).onClick(async () => {
        if (!await new ConfirmModal(p.app, p.t).ask(t("deleteProfile", { name: own.name }))) return;
        deleteProfile(s, mobile);
        await apply();
      }));
      if (s.schedule.profile !== "manual") {
        for (const [name, desc, key, unit, min] of [["editDelay", "editDelayDesc", "editDelayMs", 1e3, 1], ["cloudPoll", "cloudPollDesc", "pollIntervalMs", 6e4, 1], ["fullInterval", null, "fullIntervalMs", 36e5, 1]]) {
          if (key === "pollIntervalMs" && s.cloudMode !== "parallel") continue;
          this.vsNumber(g, name, desc, s.schedule[key] / unit, min, 1e5, async (n) => {
            setInterval_(s, key, n * unit);
            p.scheduler.configure(s.schedule);
            await p.persist();
          });
        }
        this.vsSetting(g, "editInterval", "editIntervalDesc", "editInterval", 0, 600);
        this.vsSetting(g, "startDelay", "startDelayDesc", "startDelay", 0, 600);
        this.vsSetting(g, "resumeDelay", "resumeDelayDesc", "resumeDelay", 0, 600);
        this.vsSetting(g, "minAway", "minAwayDesc", "minAway", 0, 3600);
        this.vsToggle(g, "flush", "flushDesc", "flushOnHide", () => this.display());
        if (s.flushOnHide) this.vsSetting(g, "flushDelay", "flushDelayDesc", "flushDelay", 0, 60);
        this.vsToggle(g, "fullOnStart", "fullOnStartDesc", "fullOnStart");
        this.vsToggle(g, "wifiOnly", "wifiOnlyDesc", "wifiOnly");
      }
      this.vsSetting(g, "maxRequests", "maxRequestsDesc", "maxRequests", 0, 16);
    });
    section("status", (g) => {
      this.vsField(this.vsRow(g, "statusLabel"), s.statusLabel, async (v) => {
        s.statusLabel = v.trim().slice(0, 30) || "VaultSync";
        await p.persist();
        p.refreshIndicators();
      });
      this.vsToggle(g, "statusCompact", "statusCompactDesc", "statusCompact", () => p.refreshIndicators());
      this.vsIcons(g, "idleIcon", "idleIcon", () => p.refreshIndicators());
      this.vsToggle(g, "ribbonSync", null, "ribbonSync", () => p.applyRibbon());
      this.vsIcons(g, "ribbonSyncIcon", "ribbonSyncIcon", () => p.applyRibbon());
      this.vsToggle(g, "ribbonFull", null, "ribbonFull", () => p.applyRibbon());
      this.vsIcons(g, "ribbonFullIcon", "ribbonFullIcon", () => p.applyRibbon());
      this.vsToggle(g, "notifyOnSuccess", "notifyOnSuccessDesc", "notifyOnSuccess");
      this.vsToggle(g, "notifyFileNames", "notifyFileNamesDesc", "notifyFileNames");
      this.vsToggle(g, "mobileProgress", "mobileProgressDesc", "mobileProgressAuto");
    });
    section("safety", (g) => {
      this.vsRow(g, "onConflict", "onConflictDesc").addDropdown((d) => d.addOptions({ both: t("keepBoth"), newer: t("keepNewer"), local: t("keepLocal"), remote: t("keepRemote"), ask: t("askMe") }).setValue(s.conflictPolicy).onChange(async (v) => {
      s.conflictPolicy = v;
      await p.persist();
    }));
    this.vsSetting(g, "massPercent", "massDesc", "massDeletePercent", 1, 100);
      this.vsSetting(g, "massCount", null, "massDeleteCount", 1);
      this.vsSetting(g, "maxFile", "maxFileDesc", "maxFileMB", 0, 1e6, () => p.scanned = false);
      this.vsRow(g, "skippedTitle", "skippedDesc").addButton((b) => {
        /* Opening the settings must not walk the vault: the count comes from the last time the list was built. */
        const count = p.lastSkippedCount === void 0 ? "" : " (" + p.lastSkippedCount + ")";
        b.setButtonText(t("showSkipped") + count).onClick(() => p.showSkipped());
      });
      this.vsRow(g, "alwaysExcluded").setDesc(t("alwaysExcludedDesc", { list: ALWAYS_EXCLUDED.join(", ") }));
      this.vsField(this.vsRow(g, "exclude", "excludeDesc").setClass("vaultsync-wide"), s.exclude.join("\n"), async (v) => {
        s.exclude = v.split("\n").map((x) => x.trim()).filter(Boolean);
        p.scanned = false;
        await p.persist();
      }, true);
      /* This cloud keeps versions itself: the switch is shown, but cannot be used. */
      if (p.cloud.ownHistory) this.vsRow(g, "cloudCopies", "ownHistoryDesc").addToggle((tg) => tg.setValue(false).setDisabled(true));
      if (p.cloud.copies) {
        this.vsToggle(g, "cloudCopies", "cloudCopiesDesc", "cloudCopies", () => this.display());
        if (s.cloudCopies) this.vsSetting(g, "cloudCopyDays", null, "cloudCopyDays", 1, 3650);
        this.vsRow(g, "cloudCopyList").addButton((b) => b.setButtonText(t("restore")).onClick(() => p.chooseCloudCopy()));
      }
      this.vsToggle(g, "backups", "backupsDesc", "backups", () => this.display());
      if (s.backups) {
        this.vsSetting(g, "backupDays", null, "backupDays", 1, 3650);
        this.vsSetting(g, "backupMB", null, "backupMB", 1);
      }
      this.vsRow(g, "copies").addButton((b) => b.setButtonText(t("restore")).onClick(() => this.showBackups())).addButton((b) => b.setButtonText(t("clear")).onClick(async () => {
        if (await new ConfirmModal(p.app, p.t).ask(t("clearCopies"))) await p.backups.clear();
      }));
    });
    section("service", (g) => {
      this.vsToggle(g, "hideNames", "hideNamesDesc", "logHideNames");
      new obsidian.Setting(g).setName(t("logTitle")).setDesc(p.lastStats ? t("stats", p.lastStats) : "").addButton((b) => b.setButtonText(t("show")).onClick(() => p.showLog())).addButton((b) => b.setButtonText(t("copy")).onClick(async () => {
        await navigator.clipboard.writeText(p.log.text(p.locale));
        new obsidian.Notice(t("copied"));
      }));
      this.vsRow(g, "portable", "portableDesc").addButton((b) => b.setButtonText(t("export")).onClick(() => void p.exportToFile())).addButton((b) => b.setButtonText(t("importVault")).onClick(() => void p.importFromFile())).addButton((b) => b.setButtonText(t("importPick")).onClick(() => picker.click()));
      const picker = g.createEl("input", { cls: "vaultsync-hidden", attr: { type: "file", accept: ".json,application/json" } });
      picker.addEventListener("change", async () => {
        const file = picker.files?.[0];
        picker.value = "";
        if (file) await p.importFromFile(await file.text());
      });
      if (p.lastErrors?.length) g.createEl("pre", { cls: "vaultsync-preview", text: p.lastErrors.slice(0, 20).map((e) => e.path + ": " + translateError(p.locale, e.message)).join("\n") });
    });
    const support = el.createDiv({ cls: "vaultsync-support" });
    support.createEl("p", { text: t("supportText") });
    support.createEl("a", { text: "❤ " + t("supportButton"), cls: "vaultsync-support-button", attr: { href: "https://www.donationalerts.com/r/geomaker", target: "_blank", rel: "noopener" } });
  }
};
export { VaultSyncSettingsTab };
