import * as obsidian from "obsidian";
import { en, ru, resolveLocale, translate } from "./i18n.js";
import { ChangeQueue } from "./changeQueue.js";
import { SyncDatabase } from "./localdb.js";
import { ObsidianStore } from "./fsLocal.js";
import { DEFAULT_EXCLUDE, shouldSyncPath } from "./syncPaths.js";
import { runSync } from "./sync.js";
import { defaultSchedule, dueReasons, SyncScheduler } from "./scheduler.js";
import { createEncryption, unlockEncryption, copyAndVerify } from "./fsEncrypt.js";
import { VaultSyncSettingsTab } from "./settings.js";
import { Limiter } from "./limiter.js";
import { meteredNetwork } from "./network.js";
import { JournalStore } from "./fsJournal.js";
import { pollInterval } from "./poll.js";
import { ActivityLog } from "./log.js";
import { translateError } from "./errors.js";
import { listVersions, pruneVersions, VERSIONS_DIR } from "./cloudCopies.js";
import { profileSchedule } from "./scheduler.js";
import { LogModal, ChoiceModal } from "./modals.js";
import { planCopy, runCopy } from "./transfer.js";
import { SETTINGS_FILE } from "./syncPaths.js";
import { exportSettings, parseSettings } from "./portable.js";
import { CLOUDS, cloudOf } from "./clouds/index.js";
import { ExportModal, ConflictModal, FolderModal, TextListModal, ConfirmModal } from "./modals.js";
import { parseCloudFolder } from "./folderSettings.js";
import { CopyModal } from "./copyModal.js";
import { StatusUI } from "./statusUI.js";
import { Backups } from "./backups.js";
var TextModal = class extends obsidian.Modal {
  constructor(app, t) {
    super(app);
    this.t = t;
  }
  ask(label, secret = true) {
    return new Promise((resolve) => {
      let value = "";
      let finished = false;
      this.onOpen = () => {
        this.contentEl.createEl("p", { text: label });
        const input = this.contentEl.createEl("input", { type: secret ? "password" : "text" });
        input.oninput = () => {
          value = input.value;
        };
        new obsidian.Setting(this.contentEl).addButton((b) => b.setButtonText(this.t("continue")).setCta().onClick(() => {
          finished = true;
          resolve(value || null);
          this.close();
        })).addButton((b) => b.setButtonText(this.t("cancel")).onClick(() => this.close()));
      };
      this.onClose = () => {
        if (!finished) resolve(null);
        this.contentEl.empty();
      };
      this.open();
      this.modalEl?.addClass("vaultsync-modal");
    });
  }
};
var RecoveryModal = class extends obsidian.Modal {
  constructor(app, t) {
    super(app);
    this.t = t;
  }
  showKey(key) {
    return new Promise((resolve) => {
      let saved = false;
      this.onOpen = () => {
        this.contentEl.createEl("p", { text: this.t("saveKey") });
        this.contentEl.createEl("pre", { text: key });
        new obsidian.Setting(this.contentEl).addButton((b) => b.setButtonText(this.t("savedKey")).setCta().onClick(() => {
          saved = true;
          this.close();
        }));
      };
      this.onClose = () => {
        this.contentEl.empty();
        resolve(saved);
      };
      this.open();
      this.modalEl?.addClass("vaultsync-modal");
    });
  }
};
function scopedStore(store, paths, planStat) {
  return {
    list: async () => (await Promise.all([...paths].map((p) => planStat ? planStat(p) : store.stat(p)))).filter((e) => e !== null),
    stat: (p) => store.stat(p),
    read: (p, r) => store.read(p, r),
    write: (p, data, r, meta) => store.write(p, data, r, meta),
    ...store.editTime && { editTime: (p) => store.editTime(p) },
    ...store.move && { move: (a, b, r) => {
      return store.move(a, b, r);
    } },
    trash: (p, r) => store.trash(p, r)
  };
}
function filteredStore(store, include, exclude) {
  const allowed = (p) => shouldSyncPath(p, { include, exclude }) && p !== ".obsidian" && !p.startsWith(".obsidian/");
  const guard = (p) => {
    if (!allowed(p)) throw new Error("Excluded path.");
  };
  return {
    list: async () => (await store.list()).filter((e) => allowed(e.path)),
    stat: (p) => {
      guard(p);
      return store.stat(p);
    },
    read: (p, r) => {
      guard(p);
      return store.read(p, r);
    },
    write: (p, d, r, meta) => {
      guard(p);
      return store.write(p, d, r, meta);
    },
    ...store.editTime && { editTime: (p) => {
      guard(p);
      return store.editTime(p);
    } },
    ...store.move && { move: (a, b, r) => {
      guard(a);
      guard(b);
      return store.move(a, b, r);
    } },
    trash: (p, r) => {
      guard(p);
      return store.trash(p, r);
    }
  };
}
var ListModal = class extends obsidian.Modal {
  constructor(app, t) {
    super(app);
    this.t = t;
  }
  ask(items) {
    return new Promise((resolve) => {
      this.finish = resolve;
      this.open();
      this.modalEl?.addClass("vaultsync-modal");
      if (!items.length) this.contentEl.createEl("p", { text: this.t("noCopies") });
      for (const item of items) new obsidian.Setting(this.contentEl).setName(item.label).addButton((b) => b.setButtonText(this.t("restore")).onClick(() => {
        this.finish?.(item.value);
        this.finish = void 0;
        this.close();
      }));
    });
  }
  onClose() {
    this.finish?.(null);
    this.finish = void 0;
    this.contentEl.empty();
  }
};
var VaultSyncDirect = class extends obsidian.Plugin {
  constructor() {
    super(...arguments);
    this.statusKey = "notConnected";
    this.t = (key, vars) => translate(this.locale, key, vars);
    this.authGeneration = 0;
    this.saveTail = Promise.resolve();
    this.syncGeneration = 0;
    this.resettingHistory = false;
    this.pendingMarks = /* @__PURE__ */ new Set();
    this.markScheduled = false;
  }
  get locale() {
    return resolveLocale(this.settings?.language ?? "auto", obsidian.getLanguage());
  }
  get status() {
    return this.settings && !this.settings.syncEnabled ? this.t("disabled") : this.t(this.statusKey, this.statusVars);
  }
  get lastSyncText() {
    const time = this.settings.lastSync ?? this.settings.lastPoll;
    return time ? new Intl.DateTimeFormat(this.locale, { dateStyle: "short", timeStyle: "short" }).format(time) : this.t("never");
  }
  async persist() {
    const { state: _state, queue: _queue, ...settings } = this.settings;
    const snapshot = JSON.parse(JSON.stringify({ ...settings, storageVersion: 1 }));
    const write = this.saveTail.then(() => this.saveData(snapshot));
    this.saveTail = write.catch(() => void 0);
    await write;
  }
  async onload() {
    const saved = await this.loadData();
    const { clientId: _legacyClientId, ...savedSettings } = saved ?? {};
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    this.settings = {
      language: "auto",
      syncEnabled: false,
      folderMode: "app",
      folder: "VaultSync-" + id.slice(0, 12),
      device: obsidian.Platform.isMobile ? "Android" : "Desktop",
      secretId: "vaultsync-" + id,
      schedule: defaultSchedule(obsidian.Platform.isMobile),
      include: [],
      exclude: [...DEFAULT_EXCLUDE],
      state: {},
      initialized: false,
      lastPoll: null,
      lastFull: null,
      journal: true,
      cloud: "yandex",
      cloudMode: "parallel",
      statusLabel: "VaultSync",
      statusCompact: false,
      notifyFileNames: false,
      notifyOnSuccess: false,
      mobileProgressAuto: false,
      idleIcon: "arrow-left-right",
      ribbonSync: true,
      ribbonSyncIcon: "refresh-cw",
      ribbonFull: true,
      ribbonFullIcon: "folders",
      wifiOnly: savedSettings.schedule?.allowMetered === false,
      conflictPolicy: "both",
      editInterval: 0,
      profiles: [],
      resumeDelay: 5,
      minAway: 30,
      flushDelay: 0,
      massDeletePercent: 20,
      massDeleteCount: 10,
      collapsedGroups: [],
      fullOnStart: false,
      cloudCopies: false,
      cloudCopyDays: 7,
      dropbox: { folder: "VaultSync" },
      chunked: {},
      webdav: { url: "", username: "", folder: "VaultSync", probe: null },
      maxRequests: 0,
      backups: false,
      backupDays: 7,
      backupMB: 200,
      flushOnHide: false,
      startDelay: 5,
      logHideNames: false,
      maxFileMB: 0,
      ...savedSettings
    };
    this.settings.syncEnabled = this.settings.syncEnabled === true;
    if (this.settings.folderMode !== "disk") this.settings.folderMode = "app";
    if (this.settings.syncEnabled && !this.folderValid()) {
      this.settings.syncEnabled = false;
      this.disabledReason = "offFolder";
    }
    if (!["auto", "en", "ru"].includes(this.settings.language)) this.settings.language = "auto";
    this.settings.schedule.mobile = obsidian.Platform.isMobile;
    /* Clouds never configured get the vault-named folder when first connected. */
    if (!this.settings.defaultFolders) this.settings.defaultFolders = ["yandex", "webdav", "dropbox"].filter((c) => !savedSettings.initialized && !savedSettings.connectionId && !(c === "yandex" ? savedSettings.folder : savedSettings[c]?.folder && savedSettings[c].folder !== "VaultSync"));
    delete this.settings.schedule.allowMetered;
    if (!this.settings.sizeLimitLifted) {
      if (this.settings.maxFileMB === 50) this.settings.maxFileMB = 0;
      this.settings.sizeLimitLifted = true;
    }
    /* The former default limit of 30 seconds is switched off once. */
    if (!this.settings.editIntervalReset) {
      if (this.settings.editInterval === 30) this.settings.editInterval = 0;
      this.settings.editIntervalReset = true;
    }
    /* The former default delay of 3 seconds is raised once. */
    if (!this.settings.editDelayRaised) {
      if (this.settings.schedule.editDelayMs === 3e3) this.settings.schedule.editDelayMs = 1e4;
      this.settings.editDelayRaised = true;
    }
    /* Added once to existing installations; rules removed later stay removed. */
    if (!this.settings.defaultExcludes) {
      this.settings.exclude = [.../* @__PURE__ */ new Set([...this.settings.exclude, ...DEFAULT_EXCLUDE])];
      this.settings.defaultExcludes = true;
    }
    let history;
    try {
      history = await SyncDatabase.open(
        this.settings.secretId,
        this.settings.state,
        this.settings.queue,
        this.settings.storageVersion === 1
      );
    } catch {
      new obsidian.Notice(this.t("databaseUnavailable"));
      throw new Error("Sync database unavailable.");
    }
    this.database = history.database;
    this.settings.state = history.state;
    delete this.settings.queue;
    this.settings.storageVersion = 1;
    if (history.recovered) {
      this.settings.initialized = false;
      this.settings.lastPoll = null;
      this.settings.lastFull = null;
      this.settings.lastSync = void 0;
    }
    if (!this.settings.initialized && Object.keys(this.settings.state).length) {
      this.settings.state = {};
      await this.database.saveState({});
    }
    this.register(() => this.database.close());
    this.ui = new StatusUI(this);
    this.log = new ActivityLog(this.database, () => this.settings.logHideNames);
    await this.log.load();
    /* Say why something changed by itself after a start or an update. */
    const reason = history.recovered ? "historyLost" : this.disabledReason;
    if (reason) {
      this.log.add(reason);
      void this.log.save();
      new obsidian.Notice("VaultSync: " + this.t("log_" + reason), 0);
    }
    this.queue = await ChangeQueue.open({
      load: async () => history.queue,
      save: (q) => this.database.saveQueue(q)
    });
    await this.persist();
    if (history.recovered) await this.database.acknowledgeRecovery();
    this.scheduler = new SyncScheduler(this.settings.schedule, (reasons) => this.synchronize(reasons));
    this.settingsTab = new VaultSyncSettingsTab(this.app, this);
    this.addSettingTab(this.settingsTab);
    this.statusKey = this.isConnected() ? "waiting" : "notConnected";
    this.ui.mount();
    this.updateCommands();
    this.applyRibbon();
    this.refreshIndicators();
    this.registerObsidianProtocolHandler("vaultsync-direct-auth", (params) => {
      void this.finishAuth(params.code, params.state);
    });
    this.registerInterval(window.setInterval(() => {
      void this.tick();
    }, 1e3));
    this.lastActivity = Date.now();
    this.holdUntil = Infinity;
    this.registerDomEvent(document, "visibilitychange", () => {
      if (document.visibilityState === "visible") this.onShown();
      else this.onHidden();
    });
    this.register(() => {
      window.clearTimeout(this.resumeTimer);
      window.clearTimeout(this.flushTimer);
    });
    this.registerEvent(this.app.workspace.on("quit", (tasks) => {
      if (this.settings.flushOnHide) tasks.add(() => this.flush());
    }));
    this.app.workspace.onLayoutReady(() => {
      this.watchVault();
      window.setTimeout(() => void this.start(), Math.max(0, this.settings.startDelay) * 1e3);
    });
  }
  /** Registered after layout: Obsidian emits "create" for every file while loading. */
  watchVault() {
    const changed = (file) => this.mark(file.path);
    this.registerEvent(this.app.vault.on("modify", changed));
    this.registerEvent(this.app.vault.on("create", (file) => {
      if (!obsidian.TFolder || !(file instanceof obsidian.TFolder)) changed(file);
    }));
    this.registerEvent(this.app.vault.on("delete", changed));
    this.registerEvent(this.app.vault.on("rename", (file, old) => {
      this.mark(old, file.path);
      if (!(file instanceof obsidian.TFile) && this.settings.syncEnabled) {
        this.folderRenamed = true;
        this.scheduler.request("full");
      }
    }));
  }
  get pendingCount() {
    return this.queue?.data?.items.length || 0;
  }
  /** Start-up: find outside changes, send the queue first, then poll. */
  /** One run at start-up: it sends what is queued and checks the cloud. */
  async start() {
    if (!this.settings.syncEnabled) {
      this.holdUntil = 0;
      return;
    }
    await this.whileChecking(() => this.scanExternal());
    this.holdUntil = 0;
    this.trigger = "start";
    if (this.settings.schedule.profile === "manual") return;
    if (this.settings.fullOnStart) {
      this.forceFull = true;
      this.forceReason = "startSetting";
      this.scheduler.request("full");
    } else this.scheduler.request("poll");
    await this.tick();
  }
  async whileChecking(task) {
    this.checking = (this.checking || 0) + 1;
    try {
      await task();
    } finally {
      this.checking--;
    }
  }
  onHidden() {
    this.hiddenAt = Date.now();
    window.clearTimeout(this.resumeTimer);
    window.clearTimeout(this.flushTimer);
    if (!this.settings.flushOnHide) return;
    const delay = Math.max(0, this.settings.flushDelay) * 1e3;
    if (delay) this.flushTimer = window.setTimeout(() => void this.flush(), delay);
    else void this.flush();
  }
  onShown() {
    window.clearTimeout(this.flushTimer);
    window.clearTimeout(this.resumeTimer);
    const away = this.hiddenAt ? Date.now() - this.hiddenAt : Infinity;
    if (away < this.settings.minAway * 1e3 || this.holdUntil === Infinity) return;
    const delay = Math.max(0, this.settings.resumeDelay) * 1e3;
    if (!delay) return void this.resume();
    /* The timer must not synchronize earlier than the chosen delay either. */
    this.holdUntil = Date.now() + delay;
    this.resumeTimer = window.setTimeout(() => {
      this.holdUntil = 0;
      void this.resume();
    }, delay);
  }
  get busyOrJustDone() {
    return !!(this.scheduler?.running || this.ui?.running) || Date.now() - (this.lastRunEnd || 0) < 1e4;
  }
  async resume() {
    if (!this.settings.syncEnabled || Date.now() < this.holdUntil || this.checking) return;
    await this.whileChecking(() => this.scanExternal());
    const mode = this.settings.cloudMode;
    if (mode === "turns" || mode === "parallel" && Date.now() - (this.settings.lastPoll || 0) >= this.cloud.minPollMs) {
      if (!this.busyOrJustDone) {
        this.trigger = "resume";
        this.scheduler.request("poll");
      }
    }
    await this.tick();
  }
  async flush() {
    await this.markTail;
    if (!this.settings.syncEnabled || !this.pendingCount || this.settings.schedule.profile === "manual") return;
    this.holdUntil = 0;
    this.trigger = "flush";
    this.scheduler.flush();
    this.scheduler.request("edit");
    this.flushing = true;
    try {
      await this.tick();
    } finally {
      this.flushing = false;
    }
  }
  /** Compare real files with the history. Local only; changed paths go to the queue. */
  scanExternal() {
    if (!this.settings.initialized) return Promise.resolve();
    return this.scanning || (this.scanning = (async () => {
      try {
        const local = filteredStore(new ObsidianStore(this.app, this.settings), this.settings.include, this.settings.exclude);
        const state = this.settings.state;
        const files = new Map((await local.list()).map((e) => [e.path, e]));
        const limit = this.settings.maxFileMB * 1024 * 1024;
        const changed = [...files.values()].filter((e) => state[e.path]?.localRevision !== e.revision && !(limit && Number(e.revision.split(":")[1]) > limit)).map((e) => e.path);
        for (const path of Object.keys(state)) if (!files.has(path) && shouldSyncPath(path, this.settings)) changed.push(path);
        const queued = new Set((await this.queue.snapshot()).map((i) => i.path));
        const fresh = changed.filter((p) => !queued.has(p) && !p.startsWith(".obsidian/"));
        if (fresh.length) {
          this.log.add("external", { count: fresh.length });
          this.mark(...fresh);
          await this.markTail;
        }
      } catch (error) {
        this.log.add("error", { path: "", message: error.message });
      } finally {
        this.scanning = null;
      }
    })());
  }
  /** Mark the reset in settings before clearing the local file history. */
  async resetHistory() {
    this.resettingHistory = true;
    this.syncGeneration++;
    this.scheduler.clear();
    try {
      this.settings.initialized = false;
      this.settings.lastPoll = null;
      this.settings.lastFull = null;
      this.settings.lastSync = void 0;
      await this.persist();
      await this.database.saveState({});
      await this.database.saveMeta("remoteIndex", null);
      this.settings.pending = {};
      this.scanned = false;
      this.settings.state = {};
    } catch (error) {
      this.settings.syncEnabled = false;
      this.log?.add("offReset", { message: error.message });
      void this.log?.save();
      await this.persist();
      throw error;
    } finally {
      this.resettingHistory = false;
    }
  }
  updateCommands() {
    if (this.commandLocale === this.locale) return;
    if (this.commandLocale) {
      this.removeCommand("sync");
      this.removeCommand("stop-sync");
      this.removeCommand("show-log");
      this.removeCommand("resolve-conflicts");
      this.removeCommand("skipped-files");
      this.removeCommand("copy-merge");
      this.removeCommand("dry-run");
      this.removeCommand("restore-cloud-copy");
      this.removeCommand("full-sync");
    }
    this.commandLocale = this.locale;
    this.addCommand({ id: "sync", name: this.t("syncNow"), callback: () => this.requestSync("manual") });
    this.addCommand({ id: "restore-cloud-copy", name: this.t("restoreCloudCommand"), callback: () => void this.restoreCloudCopy() });
    this.addCommand({ id: "stop-sync", name: this.t("stop"), callback: () => this.cancelSync() });
    this.addCommand({ id: "dry-run", name: this.t("dryRun"), callback: () => void this.dryRun() });
    this.addCommand({ id: "copy-merge", name: this.t("copyMerge"), callback: () => void this.openCopyDialog() });
    this.addCommand({ id: "skipped-files", name: this.t("showSkipped"), callback: () => this.showSkipped() });
    this.addCommand({ id: "resolve-conflicts", name: this.t("resolveConflicts"), callback: () => this.showConflicts() });
    this.addCommand({ id: "show-log", name: this.t("showLog"), callback: () => this.showLog() });
    this.addCommand({ id: "full-sync", name: this.t("full"), callback: () => this.requestSync("full") });
  }
  /** Remember what the plugin itself writes, so its own events are not taken for edits. */
  noteOwn(path) {
    this.ownWrites || (this.ownWrites = /* @__PURE__ */ new Map());
    let done;
    this.ownWrites.set(path, new Promise((r) => done = r));
    return done;
  }
  async withoutOwn(paths) {
    const local = new ObsidianStore(this.app, this.settings);
    const kept = [];
    for (const path of paths) {
      const own = this.ownWrites?.get(path);
      if (own) {
        const expected = await own;
        try {
          if (expected !== void 0 && ((await local.stat(path))?.revision ?? null) === expected) continue;
        } catch {
        }
        this.ownWrites.delete(path);
      }
      kept.push(path);
    }
    return kept;
  }
  mark(...paths) {
    const allowed = paths.filter((path) => shouldSyncPath(path, this.settings) && !path.startsWith(".obsidian/"));
    if (!allowed.length) return;
    for (const path of allowed) this.pendingMarks.add(path);
    if (!this.markScheduled) {
      this.markScheduled = true;
      let done;
      this.markTail = new Promise((r) => done = r);
      queueMicrotask(() => {
        this.markScheduled = false;
        const batch = [...this.pendingMarks];
        this.pendingMarks.clear();
        void this.withoutOwn(batch).then(async (kept) => {
          if (!kept.length) return;
          await this.queue.mark(...kept);
          this.lastActivity = this.lastSaveAt = Date.now();
          if (this.settings.syncEnabled) this.scheduler.edited(Date.now());
          this.refreshIndicators();
        }).catch(() => this.setStatus("queueFailed")).finally(done);
      });
    }
  }
  setStatus(status, vars) {
    this.statusKey = status;
    this.statusVars = vars;
    this.refreshIndicators();
  }
  refreshIndicators() {
    this.settingsTab?.refreshStatus();
    this.ui?.render();
  }
  applyRibbon() {
    for (const el of this.ribbons || []) el.remove?.();
    this.ribbons = [];
    const add = (enabled, icon, key, run) => {
      if (!enabled) return;
      this.ribbons.push(this.addRibbonIcon(icon, "VaultSync: " + this.t(key), run));
    };
    add(this.settings.ribbonSync, this.settings.ribbonSyncIcon, "syncNow", () => this.requestSync("manual"));
    add(this.settings.ribbonFull, this.settings.ribbonFullIcon, "full", () => this.requestSync("full"));
    this.refreshIndicators();
  }
  async exportToFile() {
    const adapter = this.app.vault.adapter;
    if (await adapter.exists(SETTINGS_FILE) && !await new ConfirmModal(this.app, this.t).ask(this.t("overwriteFile", { file: SETTINGS_FILE }))) return;
    const content = exportSettings(this.settings);
    await adapter.write(SETTINGS_FILE, content);
    const path = adapter.getFullPath?.(SETTINGS_FILE) || (this.app.vault.getName?.() || "") + "/" + SETTINGS_FILE;
    new ExportModal(this.app, this, path, content).open();
  }
  /** text: contents of a chosen file; without it the file in the vault is read. */
  async importFromFile(text) {
    try {
      const incoming = parseSettings(text ?? await this.app.vault.adapter.read(SETTINGS_FILE));
      const current = JSON.parse(exportSettings(this.settings)).settings;
      const show = (v) => JSON.stringify(v);
      const changes = Object.entries(incoming).filter(([k, v]) => show(v) !== show(current[k])).map(([k, v]) => `${k}: ${show(current[k])} \u2192 ${show(v)}`);
      if (!changes.length) {
        new obsidian.Notice("VaultSync: " + this.t("importSame"));
        return;
      }
      if (!await new ConfirmModal(this.app, this.t).ask(this.t("importConfirm") + "\n\n" + changes.join("\n"))) return;
      await this.importSettings(incoming);
      this.settingsTab?.display();
      new obsidian.Notice("VaultSync: " + this.t("imported"));
    } catch {
      new obsidian.Notice("VaultSync: " + this.t("importFailed"), 1e4);
    }
  }
  async importSettings(incoming) {
    const where = () => JSON.stringify([this.settings.cloud, this.folderName, this.settings.folderMode, this.cloud.identity(this.settings)]);
    const before = where();
    const { schedule, cloud, webdav, folder, folderMode, ...rest } = incoming;
    if (this.settings.syncEnabled) await this.setSyncEnabled(false);
    if (cloud && cloud !== this.settings.cloud) await this.switchCloud(cloud);
    if (this.settings.cloudMode === "single") this.settings.needsFullMark = true;
    Object.assign(this.settings, rest);
    for (const each of Object.values(CLOUDS)) each.applyPortable(this.settings, incoming);
    if (schedule) {
      this.settings.schedule = { ...profileSchedule(schedule.profile, obsidian.Platform.isMobile), ...schedule };
      this.scheduler.configure(this.settings.schedule);
    }
    this.scanned = false;
    const after = where();
    if (before !== after) {
      this.settings.encrypted = false;
      this.unlocked = void 0;
      await this.resetHistory();
    } else await this.persist();
    this.updateCommands();
    this.applyRibbon();
  }
  /** Show what a synchronization would do. Reads only: nothing is written anywhere. */
  /** What an ordinary synchronization would do. Reads only. */
  async mergePreview(job) {
    this.assertCanCopy();
    try {
      this.previewing = true;
      const root = this.configuredRoot();
      const disk = this.diskAt(this.settings.encrypted ? root + "/files" : root);
      let remoteStore = disk;
      if (this.settings.encrypted) {
        this.unlocked.store = disk;
        await this.unlocked.primePaths(Object.keys(this.settings.state));
        remoteStore = this.unlocked;
      }
      const remote = filteredStore(remoteStore, this.settings.include, this.settings.exclude);
      const list = async () => {
        try {
          return await remote.list();
        } catch (error) {
          if (!this.settings.initialized && /HTTP 404/.test(error.message)) return [];
          throw error;
        }
      };
      const device = new ObsidianStore(this.app, this.settings);
      device.walk = job?.walker("local");
      disk.walk = job?.walker("cloud");
      const local = filteredStore(device, this.settings.include, this.settings.exclude);
      const state = Object.fromEntries(Object.entries(this.settings.state).filter(([p]) => shouldSyncPath(p, this.settings)));
      const result = await runSync(local, { list }, state, {
        dryRun: true,
        deviceName: this.settings.device,
        remoteRevisionIsContentSha256: !this.settings.encrypted && this.cloud.contentSha256,
        storeContentHash: true,
        maxBytes: this.settings.maxFileMB * 1024 * 1024
      });
      const lines = result.actions.map((a) => this.t(a.kind) + ": " + a.path);
      return { summary: this.t("dryRunTitle", { count: result.actions.length }), lines };
    } finally {
      this.previewing = false;
    }
  }
  /** Show what a synchronization would do. Nothing is written anywhere. */
  async dryRun() {
    try {
      const { summary, lines } = await this.mergePreview();
      if (lines.length > 300) lines.splice(300, lines.length, "\u2026 +" + (lines.length - 300));
      await new ConfirmModal(this.app, this.t).ask(summary + "\n\n" + (lines.join("\n") || this.t("dryRunNothing")));
    } catch (error) {
      new obsidian.Notice("VaultSync: " + translateError(this.locale, error.message), 1e4);
    }
  }
  /** Files the server itself refused because of their size. */
  rememberRejected(errors) {
    for (const e of errors) if (e.path && /too large|HTTP 413/.test(e.message)) (this.settings.rejected || (this.settings.rejected = {}))[e.path] = Date.now();
  }
  /** Files not transferred because of size. Local files are re-read, the cloud comes from the saved list. */
  async skippedFiles() {
    const limit = this.settings.maxFileMB * 1024 * 1024, cloudLimit = this.cloud.maxUpload(this.settings);
    const rejected = this.settings.rejected || {};
    const local = new Map((await filteredStore(new ObsidianStore(this.app, this.settings), this.settings.include, this.settings.exclude).list()).map((e) => [e.path, Number(e.revision.split(":")[1])]));
    const cache = await this.database.loadMeta("remoteIndex");
    const remote = new Map(!this.settings.encrypted && cache?.key?.startsWith(this.settings.cloud + "|") ? Object.entries(cache.files).map(([path, v]) => [path, v[1] || 0]) : []);
    const found = [];
    for (const path of /* @__PURE__ */ new Set([...local.keys(), ...remote.keys()])) {
      if (!shouldSyncPath(path, this.settings)) continue;
      const size = Math.max(local.get(path) || 0, remote.get(path) || 0);
      const reason = limit && size > limit ? "over_user" : cloudLimit && !remote.has(path) && size > cloudLimit ? "over_cloud" : rejected[path] && !remote.has(path) && local.has(path) ? "over_server" : null;
      if (reason) found.push({ path, size, reason, where: local.has(path) && remote.has(path) ? "where_both" : local.has(path) ? "where_local" : "where_remote" });
    }
    this.lastSkippedCount = found.length;
    return found.sort((a, b) => b.size - a.size);
  }
  async skippedText() {
    const files = await this.skippedFiles();
    return files.length ? files.map((f) => `${f.path}\n  ${(f.size / 1048576).toFixed(1)} MB, ${this.t(f.reason)}, ${this.t(f.where)}`).join("\n") : this.t("noSkipped");
  }
  showSkipped() {
    new TextListModal(this.app, this.t, this.t("skippedTitle"), () => this.skippedText()).open();
  }
  get conflictCount() {
    return Object.keys(this.settings.pending || {}).length;
  }
  /** checked: paths this run looked at; null = everything. */
  updatePending(asked, checked) {
    const before = this.settings.pending || {};
    const pending = checked ? Object.fromEntries(Object.entries(before).filter(([p]) => !checked.has(p))) : {};
    let fresh = false;
    for (const [path, info] of asked) {
      pending[path] = info;
      if (before[path]?.localRevision !== info.localRevision || before[path]?.remoteRevision !== info.remoteRevision) fresh = true;
    }
    this.settings.pending = pending;
    if (fresh) this.showConflicts();
  }
  showConflicts() {
    if (this.conflictsOpen) return;
    if (!this.conflictCount) return void new obsidian.Notice("VaultSync: " + this.t("noConflicts"));
    this.conflictsOpen = true;
    new ConflictModal(this.app, this).open();
  }
  decide(path, choice) {
    const c = this.settings.pending?.[path];
    if (!c) return;
    (this.decisions || (this.decisions = /* @__PURE__ */ new Map())).set(path, { choice, localRevision: c.localRevision, remoteRevision: c.remoteRevision });
  }
  /** Apply the answers with an ordinary run, which re-checks that nothing changed meanwhile. */
  async applyDecisions() {
    this.conflictsOpen = false;
    if (this.decisions?.size) {
      this.mark(...this.decisions.keys());
      await this.markTail;
      this.requestSync("manual");
    }
  }
  /** Where unfinished uploads are remembered, and how their progress is shown. */
  uploadSessions(prefix) {
    const key = (path) => "upload:" + prefix + "|" + path;
    return {
      load: (path) => this.database.loadMeta(key(path)),
      save: (path, session) => this.database.saveMeta(key(path), session),
      progress: (path, done, total, event) => {
        const percent = Math.round(done / total * 100);
        if (event === "resumed") this.log.add("resumed", { path, percent });
        this.ui?.part(percent);
      }
    };
  }
  showLog() {
    new LogModal(this.app, this).open();
  }
  /** First setup after connecting: choose how to fill the empty side. */
  /** "VaultSync/<vault name>", with characters no cloud accepts replaced. */
  defaultFolder() {
    const name = String(this.app.vault.getName?.() || "Vault").replace(/[\\/:*?"<>|\x00-\x1f]/g, "-").replace(/[. ]+$/, "").trim() || "Vault";
    return "VaultSync/" + name;
  }
  /** A typed or picked path: validated, created on request, confirmed before history is reset. */
  async applyFolder(value) {
    this.setLimit();
    const path = value.trim().replace(/^\/+|\/+$/g, "");
    if (path === this.folderName) return false;
    if (!path || parseCloudFolder(path, "disk") !== path) {
      new obsidian.Notice(this.t("invalidDiskPath"));
      return false;
    }
    try {
      const cut = path.lastIndexOf("/"), parent = cut < 0 ? "" : path.slice(0, cut), name = path.slice(cut + 1);
      let exists = false;
      try {
        exists = (await this.cloud.browse(this, parent)).folders.includes(name);
      } catch (error) {
        if (!/HTTP 404/.test(error.message)) throw error;
      }
      if (!exists) {
        if (!await new ConfirmModal(this.app, this.t).ask(this.t("folderCreate", { folder: path }))) return false;
        this.setLimit();
        await this.cloud.createFolder(this, path);
      }
      if (!await new ConfirmModal(this.app, this.t).ask(this.t("folderSwitch", { folder: path }))) return false;
      if (this.settings.syncEnabled) await this.setSyncEnabled(false);
      this.folderName = path;
      this.settings.encrypted = false;
      await this.resetHistory();
      return true;
    } catch (error) {
      new obsidian.Notice("VaultSync: " + translateError(this.locale, error.message), 1e4);
      return false;
    }
  }
  async chooseFolder() {
    this.setLimit();
    const chosen = await new FolderModal(this.app, this.t, (rel) => this.cloud.browse(this, rel), (parent, name) => this.createCloudFolder(parent, name)).ask(this.folderName);
    if (chosen === null || chosen === this.folderName) return;
    if (!chosen || parseCloudFolder(chosen, "disk") !== chosen) {
      new obsidian.Notice(this.t("invalidDiskPath"));
      return;
    }
    if (this.settings.syncEnabled) await this.setSyncEnabled(false);
    this.folderName = chosen;
    await this.resetHistory();
  }
  /** Returns the new path, or throws with a message for the person. */
  async createCloudFolder(parent, name) {
    this.setLimit();
    const path = parent ? parent + "/" + name : name;
    if (!name || name.includes("/") || parseCloudFolder(path, "disk") !== path) throw new Error("Invalid folder name.");
    if ((await this.cloud.browse(this, parent)).folders.some((f) => f.toLowerCase() === name.toLowerCase())) throw new Error("A folder with this name already exists.");
    this.setLimit();
    await this.cloud.createFolder(this, path);
    return path;
  }
  async countSides(job) {
    const store = new ObsidianStore(this.app, this.settings);
    store.walk = job?.walker("local");
    const local = await filteredStore(store, this.settings.include, this.settings.exclude).list();
    let cloud = [];
    try {
      const disk = this.diskAt(this.configuredRoot());
      disk.walk = job?.walker("cloud");
      cloud = (await disk.list()).filter((e) => shouldSyncPath(e.path, this.settings));
    } catch (error) {
      if (!/HTTP 404/.test(error.message)) throw error;
    }
    return { local: local.length, cloud: cloud.length };
  }
  /** Offered once after connecting; later from the settings. */
  async firstSetup() {
    if (!this.settings.initialized) await this.openCopyDialog();
  }
  async openCopyDialog() {
    if (this.wizardOpen) return;
    if (this.ui.running || this.previewing) return void new obsidian.Notice("VaultSync: " + this.t("alreadyRunning"));
    if (!this.isConnected()) return void new obsidian.Notice("VaultSync: " + this.t("connectFirst"));
    this.wizardOpen = true;
    try {
      await new CopyModal(this.app, this).ask();
    } finally {
      this.wizardOpen = false;
      this.settingsTab?.display();
    }
  }
  /** The person has already confirmed: the first-merge question is not asked again. */
  async runMerge() {
    this.preApproved = true;
    if (this.settings.syncEnabled) this.requestSync("full");
    else await this.setSyncEnabled(true);
  }
  /** One-direction copy with a preview. Resolves true when everything succeeded. */
  assertCanCopy() {
    if (this.ui.running || this.previewing) throw new Error("Synchronization is running.");
    if (!this.folderValid() || !this.isConnected()) throw new Error("No connection to the cloud.");
    if (this.settings.encrypted && !this.unlocked) throw new Error("Unlock encryption first.");
  }
  /** Look at both sides and build the plan. Changes nothing but an empty target folder. */
  async prepareCopy(direction, mirror, job) {
    this.assertCanCopy();
    this.previewing = true;
    try {
      const root = this.configuredRoot();
      const disk = this.diskAt(this.settings.encrypted ? root + "/files" : root);
      if (direction === "upload") await disk.ensureRoot();
      if (!this.settings.encrypted && await disk.stat("vaultsync-envelope.json").catch(() => null)) throw new Error("The cloud folder is encrypted.");
      let remoteStore = disk;
      if (this.settings.encrypted) {
        this.unlocked.store = disk;
        remoteStore = this.unlocked;
      }
      const cloud = filteredStore(remoteStore, this.settings.include, this.settings.exclude);
      const remote = { ...cloud, read: (p, r) => cloud.read(p, r), write: (p, d, r) => cloud.write(p, d, r), trash: (p, r) => cloud.trash(p, r), list: async () => {
        try {
          return await cloud.list();
        } catch (error) {
          if (/HTTP 404/.test(error.message)) return [];
          throw error;
        }
      } };
      /* Whatever this replaces or removes on the device is kept, whatever the switch says. */
      const keep = { save: (path) => this.backups.save(path, true) };
      const device = new ObsidianStore(this.app, this.settings, keep, (path) => this.noteOwn(path));
      device.walk = job?.walker("local");
      disk.walk = job?.walker("cloud");
      const local = filteredStore(device, this.settings.include, this.settings.exclude);
      const plan = await planCopy(local, remote, {
        direction,
        mirror,
        state: this.settings.state,
        contentRevision: !this.settings.encrypted && this.cloud.contentSha256,
        maxBytes: this.settings.maxFileMB * 1024 * 1024,
        job
      });
      if (direction === "download") {
        const bytes = [...plan.replace, ...plan.remove].reduce((sum, x) => sum + (Number(x.l.revision.split(":")[1]) || 0), 0);
        if (bytes > this.settings.backupMB * 1024 * 1024) throw new Error("Safety copies would exceed their size limit. Raise the limit first.");
      }
      const lines = [
        ...plan.add.map((x) => "+ " + x.path),
        ...plan.replace.map((x) => "~ " + x.path),
        ...plan.remove.map((x) => "\u2715 " + x.path)
      ];
      let summary = this.t("copySummary", { add: plan.add.length, replace: plan.replace.length, remove: plan.remove.length });
      if (direction === "upload" && plan.remove.length && this.cloud.permanentDelete) summary += "\n" + this.t("davDelete");
      if (direction === "upload" && (plan.replace.length || plan.remove.length)) summary += "\n" + this.t("cloudNotKept");
      return { plan, local, remote, summary, lines };
    } finally {
      this.previewing = false;
    }
  }
  async runPrepared(prepared, job) {
    const { plan, local, remote } = prepared, direction = plan.direction;
    try {
      this.assertCanCopy();
      this.previewing = true;
      this.ui.begin(true, "kindCopy");
      this.ui.plan(plan.add.length + plan.replace.length + plan.remove.length);
      const result = await runCopy(local, remote, plan, (a) => {
        this.log.add("action", { action: a.kind, path: a.path });
        this.ui.action(a);
      }, job);
      await this.markTail;
      this.lastErrors = result.errors;
      for (const e of result.errors.slice(0, 50)) this.log.add("error", e);
      await this.database.saveMeta("remoteIndex", null);
      this.settings.walkNext = "copy";
      this.scanned = false;
      if (direction === "upload" && (plan.add.length || plan.replace.length || plan.remove.length)) this.settings.needsFullMark = true;
      if (!result.errors.length && !result.stopped) {
        this.settings.state = result.state;
        await this.database.saveState(result.state);
        this.settings.initialized = true;
        this.settings.lastSync = this.settings.lastPoll = Date.now();
        await this.queue.acknowledgeMany(await this.queue.snapshot());
        this.scheduler.editDue = null;
      }
      await this.persist();
      this.log.add("copied", { count: plan.add.length + plan.replace.length + plan.remove.length });
      await this.log.save();
      this.statusKey = result.errors.length ? "pendingErrors" : "synced";
      this.ui.finish();
      return !result.errors.length && !result.stopped;
    } catch (error) {
      await this.copyFailed(error);
      return false;
    } finally {
      this.previewing = false;
      this.refreshIndicators();
    }
  }
  async copyFailed(error) {
    this.log.add("error", { path: "", message: error.message });
    await this.log.save();
    if (this.ui.running) {
      this.statusKey = "syncFailed";
      this.lastErrors = [{ path: "", message: error.message }];
      this.ui.finish(error);
    } else new obsidian.Notice("VaultSync: " + translateError(this.locale, error.message), 1e4);
  }
  /** One direction, with a single confirmation. */
  async initialCopy(direction, mirror) {
    try {
      const prepared = await this.prepareCopy(direction, mirror);
      const { summary, lines } = prepared;
      if (!await new ConfirmModal(this.app, this.t).ask(summary + "\n\n" + lines.slice(0, 200).join("\n"))) return false;
      return await this.runPrepared(prepared);
    } catch (error) {
      await this.copyFailed(error);
      return false;
    }
  }
  cancelSync() {
    if (!this.ui?.running) {
      new obsidian.Notice("VaultSync: " + this.t("nothingRunning"));
      return;
    }
    this.cancelled = true;
    this.syncGeneration++;
    this.log.add("stopped");
    new obsidian.Notice("VaultSync: " + this.t("stopping"));
  }
  async tick() {
    if (!this.settings.syncEnabled || this.resettingHistory) return;
    if (!navigator.onLine) {
      if (this.statusKey !== "offline") this.setStatus("offline");
      return;
    }
    if (this.statusKey === "offline") this.setStatus("waiting");
    const now = Date.now();
    if (this.checking || this.previewing || this.paused || now < (this.retryAt || 0) || now < (this.holdUntil || 0)) return;
    const pollIntervalMs = pollInterval(this.settings.schedule.pollIntervalMs, now, this.lastActivity || 0, this.cloud.minPollMs);
    const mode = this.settings.cloudMode;
    const idle = !this.scheduler.running && !this.ui?.running;
    for (const reason of idle ? dueReasons({ ...this.settings.schedule, pollIntervalMs }, now, this.settings.lastPoll, this.settings.lastFull) : [])
      if (mode === "parallel" || reason === "full" && mode === "turns") {
        if (reason === "full") this.dailyDue = true;
        this.scheduler.request(reason);
      }
    if (mode !== "parallel" && this.failures && this.pendingCount) this.scheduler.request("edit");
    if (idle) await this.holdRecentNotes(now);
    /* Only runs started by the timer are limited; manual and flush runs are not. */
    this.limitEdits = !this.flushing;
    try {
      await this.scheduler.tick(now, { online: navigator.onLine, blocked: !!this.settings.wifiOnly && meteredNetwork() === true });
    } catch (error) {
      this.backoff();
      this.lastErrors = [{ path: "", message: error instanceof Error ? error.message : "Sync failed" }];
      this.log.add("error", this.lastErrors[0]);
      void this.log.save();
      if (this.settings.syncEnabled) this.setStatus("syncFailed");
    } finally {
      this.limitEdits = false;
    }
  }
  /** When an existing note may be sent again; 0 = now. */
  async allowedAt(path, now) {
    const gap = Math.max(0, this.settings.editInterval) * 1e3, sent = this.lastSent?.get(path);
    if (!gap || !sent || now - sent >= gap) return 0;
    try {
      return await this.app.vault.adapter.stat(path) ? sent + gap : 0;
    } catch {
      return 0;
    }
  }
  logHeld(ms) {
    this.log.add("held", { seconds: Math.max(1, Math.round(ms / 1e3)) });
    void this.log.save();
  }
  /** Postpone the edit run while everything queued was sent only a moment ago. */
  async holdRecentNotes(now) {
    const due = this.scheduler.editDue;
    if (due === null || now < due || this.flushing || !this.queue?.data) return;
    const items = await this.queue.snapshot();
    if (!items.length) {
      if (!this.markScheduled) this.scheduler.editDue = null;
      return;
    }
    const times = await Promise.all(items.map((i) => this.allowedAt(i.path, now)));
    if (this.scheduler.editDue === due && times.every((t) => t)) {
      this.scheduler.editDue = Math.min(...times);
      this.logHeld(this.scheduler.editDue - now);
    }
  }
  backoff() {
    this.failures = (this.failures || 0) + 1;
    this.retryAt = Date.now() + Math.min(15 * 6e4, 5e3 * 4 ** (this.failures - 1));
  }
  requestSync(reason) {
    if (this.ui?.running) new obsidian.Notice("VaultSync: " + this.t("alreadyRunning"));
    else if (!this.settings.syncEnabled) new obsidian.Notice("VaultSync: " + this.t("disabled"));
    else {
      this.userAsked = true;
      this.trigger = "manual";
    }
    if (!this.settings.syncEnabled) {
      new obsidian.Notice(this.t("enableSettings"));
      return;
    }
    this.paused = false;
    this.holdUntil = 0;
    this.retryAt = 0;
    this.failures = 0;
    this.scheduler.request(reason === "full" ? "manual" : reason);
    if (reason === "full") {
      this.forceFull = true;
      this.forceReason = this.enabling ? "enabled" : "button";
    }
    if (reason === "full") this.settings.lastFull = null;
    void this.tick();
  }
  async setSyncEnabled(enabled) {
    if (enabled && !this.folderValid()) {
      new obsidian.Notice(this.t("folderRequired"));
      this.settingsTab?.display();
      return;
    }
    this.settings.syncEnabled = enabled;
    this.syncGeneration++;
    if (!enabled) {
      this.scheduler.clear();
      this.setStatus("disabled");
    } else {
      this.setStatus("enabled");
    }
    await this.persist();
    if (!enabled) await this.scheduler.waitForIdle();
    if (enabled && this.settings.syncEnabled) {
      this.enabling = true;
      this.requestSync("full");
      this.enabling = false;
    }
  }
  getSecret() {
    const raw = this.app.secretStorage.getSecret(this.settings.secretId);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  putSecret(tokens) {
    this.app.secretStorage.setSecret(this.settings.secretId, JSON.stringify(tokens));
  }
  get cloud() {
    return cloudOf(this.settings);
  }
  connect() {
    return CLOUDS.yandex.connect(this);
  }
  async finishAuth(code, state) {
    const attempt = this.attempt;
    this.attempt = void 0;
    if (!attempt) {
      new obsidian.Notice(this.t("authExpired"));
      return;
    }
    await CLOUDS[attempt.cloud].finishAuth(this, attempt, code, state);
  }
  disconnect() {
    CLOUDS.yandex.disconnect(this);
  }
  token() {
    return CLOUDS.yandex.token(this);
  }
  /** Common end of every successful connection. */
  async connected() {
    if (!this.settings.initialized && (this.settings.defaultFolders || []).includes(this.settings.cloud)) {
      this.folderName = this.defaultFolder();
      this.settings.defaultFolders = this.settings.defaultFolders.filter((c) => c !== this.settings.cloud);
    }
    this.settings.connectionId = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
    this.scanned = false;
    await this.persist();
    this.setStatus("connected");
  }
  folderValid() {
    return this.cloud.folderValid(this.settings);
  }
  isConnected() {
    return this.cloud.isConnected(this);
  }
  get folderName() {
    return this.cloud.getFolder(this.settings);
  }
  set folderName(value) {
    this.cloud.setFolder(this.settings, value);
  }
  setLimit() {
    const auto = obsidian.Platform.isMobile ? 4 : 8;
    const max = this.settings.maxRequests > 0 ? Math.min(16, Math.floor(this.settings.maxRequests)) : auto;
    if (this.limiter?.max !== max) {
      const requests = this.limiter?.requests || 0;
      this.limiter = new Limiter(max);
      this.limiter.requests = requests;
      this.limiter.onRetry = (status) => this.log?.add("retry", { status });
    }
  }
  /** Separate history per cloud: switching always starts with a previewed first merge. */
  async switchCloud(cloud) {
    if (cloud === this.settings.cloud || !CLOUDS[cloud]) return;
    if (this.settings.syncEnabled) await this.setSyncEnabled(false);
    const profiles = this.settings.encryptedClouds || (this.settings.encryptedClouds = {});
    profiles[this.settings.cloud] = !!this.settings.encrypted;
    this.settings.cloud = cloud;
    this.settings.encrypted = !!profiles[cloud];
    this.unlocked = void 0;
    await this.resetHistory();
    this.log.add("cloud", { cloud });
    await this.log.save();
  }
  connectWebdav(password) {
    return CLOUDS.webdav.connect(this, password);
  }
  diskAt(root) {
    this.setLimit();
    this.folderSets || (this.folderSets = /* @__PURE__ */ new Map());
    const key = this.cacheKey(root);
    if (!this.folderSets.has(key)) this.folderSets.set(key, /* @__PURE__ */ new Set());
    return this.cloud.createStore(this, root, this.folderSets.get(key));
  }
  cacheKey(root) {
    return this.settings.cloud + "|" + (this.settings.connectionId || "") + this.cloud.identity(this.settings) + "|" + root;
  }
  deviceId() {
    let id = this.app.loadLocalStorage("vaultsync-device");
    if (!id) {
      id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
      this.app.saveLocalStorage("vaultsync-device", id);
    }
    return id;
  }
  configuredRoot(folder = this.folderName) {
    return this.cloud.root(this.settings, folder);
  }
  async unlock(recovery = false) {
    try {
      if (!this.folderName) {
        new obsidian.Notice(this.t("folderRequired"));
        return;
      }
      const root = this.diskAt(this.configuredRoot());
      const entry = await root.stat("vaultsync-envelope.json");
      if (!entry) throw new Error("Missing envelope");
      const envelope = JSON.parse(new TextDecoder().decode(await root.read(entry.path, entry.revision)));
      const credential = await new TextModal(this.app, this.t).ask(recovery ? this.t("recoveryKey") : this.t("encryptionPassword"));
      if (!credential) return;
      this.unlocked = await unlockEncryption(
        this.diskAt(this.configuredRoot() + "/files"),
        envelope,
        recovery ? { recovery: credential } : { password: credential }
      );
      if (!this.settings.encrypted) {
        this.settings.encrypted = true;
        await this.resetHistory();
      }
      new obsidian.Notice(this.t("unlocked"));
    } catch {
      new obsidian.Notice(this.t("unlockFailed"));
    }
  }
  async enableEncryption() {
    try {
      if (!this.settings.syncEnabled) {
        new obsidian.Notice(this.t("enableFirst"));
        return;
      }
      if (!this.isConnected() || !this.settings.initialized || this.settings.encrypted) {
        new obsidian.Notice(this.t("firstSync"));
        return;
      }
      const password = await new TextModal(this.app, this.t).ask(this.t("choosePassword"));
      if (!password) return;
      const repeat = await new TextModal(this.app, this.t).ask(this.t("repeatPassword"));
      if (password !== repeat) {
        new obsidian.Notice(this.t("mismatch"));
        return;
      }
      const setup = await createEncryption(password);
      if (!await new RecoveryModal(this.app, this.t).showKey(setup.recovery)) return;
      const folder = this.folderName + "-encrypted-" + Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join("");
      if (this.cloud.confirmEncryptionTarget(this.settings) && !await new ConfirmModal(this.app, this.t).ask(this.t("encryptTarget") + "\n" + this.configuredRoot(folder))) return;
      await this.setSyncEnabled(false);
      const root = this.diskAt(this.configuredRoot(folder));
      await root.ensureRoot();
      await root.write("vaultsync-envelope.json", new TextEncoder().encode(JSON.stringify(setup.envelope)), null);
      const files = this.diskAt(this.configuredRoot(folder) + "/files");
      await files.ensureRoot();
      const encrypted = await setup.openStore(files);
      await copyAndVerify(this.diskAt(this.configuredRoot()), encrypted);
      this.folderName = folder;
      this.settings.encrypted = true;
      this.unlocked = encrypted;
      await this.resetHistory();
      new obsidian.Notice(this.t("copyVerified"));
      await this.setSyncEnabled(true);
    } catch {
      new obsidian.Notice(this.t("migrationFailed"));
    }
  }
  get backups() {
    return this._backups || (this._backups = new Backups(this.app.vault.adapter, (this.app.vault.configDir || ".obsidian") + "/plugins/vaultsync-direct/backups", () => ({ enabled: this.settings.backups, days: this.settings.backupDays, maxMB: this.settings.backupMB })));
  }
  async cloudContext() {
    if (!this.isConnected()) throw new Error("No connection to the cloud.");
    if (!this.cloud.copies) throw new Error("Cloud copies are only available for Yandex Disk.");
    if (this.settings.encrypted && !this.unlocked) throw new Error("Unlock encryption first.");
    const root = this.configuredRoot();
    const store = this.diskAt(this.settings.encrypted ? root + "/files" : root);
    return { store, name: (path) => this.settings.encrypted ? this.unlocked.name(path) : path };
  }
  /** Without a path: every copy (for encrypted vaults the newest 30, to read their names). */
  async cloudVersions(path) {
    const { store, name } = await this.cloudContext();
    let versions = await listVersions(store, path === void 0 ? void 0 : await name(path));
    if (path !== void 0) return versions.map((v) => ({ ...v, stored: v.path, path }));
    if (!this.settings.encrypted) return versions.map((v) => ({ ...v, stored: v.path }));
    const named = [];
    for (const v of versions.slice(0, 30)) named.push({ ...v, stored: v.path, path: (await this.unlocked.unpack(await store.download(v.id), v.path)).path });
    return named;
  }
  async readVersion(version) {
    const { store } = await this.cloudContext();
    const data = await store.download(version.id);
    return this.settings.encrypted ? (await this.unlocked.unpack(data, version.stored)).content : data;
  }
  async restoreVersion(version) {
    const data = new Uint8Array(await this.readVersion(version));
    const preview = new TextDecoder().decode(data.slice(0, 2e3));
    const question = this.t("confirmCloudRestore", { path: version.path, date: new Date(version.time).toLocaleString(this.locale), device: version.device });
    if (!await new ConfirmModal(this.app, this.t).ask(question + (preview.includes("\0") ? "" : "\n\n" + preview))) return false;
    const local = new ObsidianStore(this.app, this.settings);
    const current = await local.stat(version.path);
    if (current) await this.backups.save(version.path, true);
    await local.write(version.path, data, current?.revision ?? null);
    this.mark(version.path);
    this.log.add("restored", { path: version.path });
    await this.log.save();
    return true;
  }
  /** path undefined = all copies (settings); otherwise the given note (command palette). */
  async chooseCloudCopy(path) {
    try {
      const versions = await this.cloudVersions(path);
      if (!versions.length) {
        new obsidian.Notice(this.t(this.settings.cloudCopies ? "noCloudCopies" : "noCloudCopiesOff"));
        return;
      }
      const chosen = await new ListModal(this.app, this.t).ask(versions.slice(0, 100).map((v) => ({ label: new Date(v.time).toLocaleString(this.locale) + " \u2014 " + v.device + " \u2014 " + v.path, value: v })));
      if (chosen && await this.restoreVersion(chosen)) new obsidian.Notice(this.t("restored"));
    } catch (error) {
      new obsidian.Notice(translateError(this.locale, error.message));
    }
  }
  restoreCloudCopy() {
    if (this.cloud.ownHistory) {
      new obsidian.Notice("VaultSync: " + this.t("useCloudHistory", { cloud: this.cloud.title }), 1e4);
      return Promise.resolve();
    }
    const file = this.app.workspace.getActiveFile();
    if (!file) {
      new obsidian.Notice(this.t("openNote"));
      return Promise.resolve();
    }
    return this.chooseCloudCopy(file.path);
  }
  async restoreBackup(entry) {
    const local = new ObsidianStore(this.app, this.settings, this.backups);
    const data = new Uint8Array(await this.backups.read(entry.id));
    const current = await local.stat(entry.path);
    await local.write(entry.path, data, current?.revision ?? null);
    this.mark(entry.path);
    this.log.add("restored", { path: entry.path });
    await this.log.save();
  }
  async synchronize(reasons) {
    const daily = !!this.dailyDue && reasons.includes("full");
    const source = this.trigger || (reasons.includes("edit") ? "edit" : "timer");
    this.trigger = void 0;
    if (reasons.includes("full")) this.dailyDue = false;
    this.dailyRun = daily;
    this.log?.add("start", { source, reasons: reasons.map((r) => r === "full" && daily ? "daily" : r).join(","), ...source === "edit" && this.lastSaveAt && { after: Math.round((Date.now() - this.lastSaveAt) / 1e3) } });
    const manual = !!this.userAsked;
    this.userAsked = false;
    this.cancelled = false;
    let failure;
    if (this.settings.syncEnabled) this.ui?.begin(manual, reasons.includes("full") || this.forceFull ? "kindFull" : reasons.includes("manual") ? "kindManual" : reasons.includes("poll") ? "kindCheck" : "kindQuick");
    const started = Date.now(), before = this.limiter?.requests || 0;
    try {
      await this.performSync(reasons);
    } catch (error) {
      failure = error;
      if (!this.cancelled) throw error;
    } finally {
      this.lastRunEnd = Date.now();
      this.lastStats = { requests: (this.limiter?.requests || 0) - before, seconds: (Date.now() - started) / 1e3 };
      this.log?.add("end", this.lastStats);
      await this.log?.save();
      if (this.ui?.running) {
        if (failure) this.lastErrors = [{ path: "", message: failure.message }];
        if (this.cancelled) {
          this.statusKey = "waiting";
          this.holdUntil = Date.now() + 6e4;
        } else if (failure) this.statusKey = "syncFailed";
        this.ui.finish(failure);
      }
      if (!this.settings.initialized && ["syncFailed", "pendingErrors"].includes(this.statusKey) || !this.settings.initialized && failure) this.paused = true;
      this.refreshIndicators();
    }
  }
  async performSync(reasons) {
    if (!this.settings.syncEnabled) return;
    const generation = this.syncGeneration;
    const checkActive = () => {
      if (!this.settings.syncEnabled || generation !== this.syncGeneration) throw new Error("Synchronization disabled.");
    };
    if (!this.isConnected()) {
      this.setStatus("notConnected");
      return;
    }
    const root = this.configuredRoot();
    this.setStatus("syncing");
    const disk = this.diskAt(root);
    if (!this.settings.initialized && !this.settings.encrypted) await disk.ensureRoot();
    checkActive();
    const mode = this.settings.cloudMode;
    const fullWalk = mode === "parallel" && !this.settings.journal || this.forceFull || reasons.includes("full");
    if (!this.settings.encrypted && (!this.settings.initialized || fullWalk) && await disk.stat("vaultsync-envelope.json")) {
      checkActive();
      this.setStatus("encryptedDetected");
      return;
    }
    if (this.settings.encrypted && !this.unlocked) {
      this.setStatus("unlockRequired");
      return;
    }
    const local = filteredStore(new ObsidianStore(this.app, this.settings, this.backups, (path) => this.noteOwn(path)), this.settings.include, this.settings.exclude);
    const raw = this.settings.encrypted ? this.diskAt(root + "/files") : disk;
    const key = this.cacheKey(raw.root);
    const saved = await this.database.loadMeta("folders:" + key);
    for (const folder of saved || []) raw.knownFolders.add(folder);
    const folderCount = raw.knownFolders.size;
    const journal = new JournalStore(raw, {
      key,
      full: fullWalk,
      fullReason: this.forceFull ? this.forceReason || this.settings.walkNext || "button" : !this.settings.journal && mode === "parallel" ? "journalOff" : this.dailyRun ? "daily" : this.folderRenamed ? "folderRename" : "button",
      noCacheReason: this.settings.walkNext || "noCache",
      cache: await this.database.loadMeta("remoteIndex"),
      deviceId: this.deviceId(),
      own: await this.database.loadMeta("journal:" + key),
      saveOwn: (own) => this.database.saveMeta("journal:" + key, own),
      newDeviceId: (id) => this.app.saveLocalStorage("vaultsync-device", id)
    });
    const saveCaches = async (stale) => {
      if (stale) await this.database.saveMeta("remoteIndex", null);
      else if (journal.dirty) await this.database.saveMeta("remoteIndex", journal.cache);
      if (raw.knownFolders.size !== folderCount) await this.database.saveMeta("folders:" + key, [...raw.knownFolders]);
    };
    if (this.settings.encrypted) this.unlocked.store = journal;
    const remoteNames = (list) => this.settings.encrypted ? Promise.all(list.map((p) => this.unlocked.name(p))) : list;
    const remote = filteredStore(this.settings.encrypted ? this.unlocked : journal, this.settings.include, this.settings.exclude);
    let snapshot = await this.queue.snapshot();
    if (this.limitEdits && reasons.length === 1 && reasons[0] === "edit") {
      const now = Date.now(), times = await Promise.all(snapshot.map((i) => this.allowedAt(i.path, now)));
      const held = times.filter((t) => t);
      if (held.length && held.length < snapshot.length) {
        snapshot = snapshot.filter((_, i) => !times[i]);
        this.scheduler.editDue = Math.min(...held);
        this.logHeld(this.scheduler.editDue - now);
      }
    }
    let incremental = this.settings.initialized && reasons.length === 1 && reasons[0] === "edit" && snapshot.length > 0 && !(mode !== "parallel" && this.needFull);
    const pendingKey = "unannounced:" + key;
    if (this.settings.needsFullMark && mode !== "single") {
      /* More paths than a batch holds: other devices reconcile fully. */
      await journal.refresh();
      await journal.announce(Array(201).fill(""));
      this.settings.needsFullMark = false;
      await this.persist();
    }
    if (mode === "turns") {
      /* A batch interrupted before its mark is announced now. */
      const pending = await this.database.loadMeta(pendingKey);
      if (pending?.length) {
        await journal.refresh();
        await journal.announce(pending);
        await this.database.saveMeta(pendingKey, []);
      }
      /* The other devices' journal files are the mark: one listing before every send. */
      if (incremental) {
        await journal.refresh();
        checkActive();
        if (journal.changed) incremental = false;
      }
    }
    raw.trusted = mode !== "parallel" && incremental && !!journal.cache;
    raw.versions = { enabled: () => this.settings.cloudCopies, device: () => this.settings.device };
    if (this.settings.encrypted && !incremental)
      await this.unlocked.primePaths(Object.keys(this.settings.state));
    const pollOnly = this.scanned && this.settings.initialized && !fullWalk && !snapshot.length && reasons.every((x) => x === "poll");
    if (pollOnly) {
      await journal.refresh();
      if (journal.walked) this.log.add("walk", { reason: journal.walkReason });
      checkActive();
      if (!journal.changed) {
        await saveCaches(false);
        this.needFull = false;
        this.failures = 0;
        this.settings.lastPoll = this.settings.lastSync = Date.now();
        this.setStatus("synced");
        await this.persist();
        return;
      }
    }
    const paths = new Set(snapshot.map((item) => item.path).filter((p) => shouldSyncPath(p, this.settings)));
    const selectedState = incremental ? Object.fromEntries(Object.entries(this.settings.state).filter(([p]) => paths.has(p))) : Object.fromEntries(Object.entries(this.settings.state).filter(([p]) => shouldSyncPath(p, this.settings) && !p.startsWith(".obsidian/")));
    const persistState = async (state) => {
      checkActive();
      const next = { ...this.settings.state };
      for (const p of Object.keys(selectedState)) delete next[p];
      Object.assign(next, state);
      await this.database.saveState(next);
      checkActive();
      this.settings.state = next;
    };
    const guarded = (store) => ({
      ...store.move && { move: (a, b, rev) => {
        checkActive();
        return store.move(a, b, rev);
      } },
      list: () => {
        checkActive();
        return store.list();
      },
      stat: (p) => {
        checkActive();
        return store.stat(p);
      },
      read: (p, rev) => {
        checkActive();
        return store.read(p, rev);
      },
      write: (p, data, rev, meta) => {
        checkActive();
        return store.write(p, data, rev, meta);
      },
      ...store.editTime && { editTime: (p) => {
        checkActive();
        return store.editTime(p);
      } },
      trash: (p, rev) => {
        checkActive();
        return store.trash(p, rev);
      }
    });
    const planStat = journal.cache && (async (p) => {
      /* The cache is keyed by cloud names; the plan needs vault paths. */
      const entry = journal.cached(this.settings.encrypted ? await this.unlocked.name(p) : p);
      return entry && { ...entry, path: p };
    });
    const l = guarded(incremental ? scopedStore(local, paths) : local);
    const r = guarded(incremental ? scopedStore(remote, paths, planStat) : remote);
    const asked = /* @__PURE__ */ new Map();
    const options = {
      deviceName: this.settings.device,
      onState: persistState,
      checkpointEvery: 32,
      concurrency: obsidian.Platform.isMobile ? 4 : 12,
      memoryBytes: (obsidian.Platform.isMobile ? 32 : 128) * 1024 * 1024,
      maxBytes: this.settings.maxFileMB * 1024 * 1024,
      maxUploadBytes: this.cloud.maxUpload(this.settings),
      partial: incremental,
      conflictPolicy: this.settings.conflictPolicy,
      recordTime: true,
      choiceFor: (path, l, r) => {
        const d = this.decisions?.get(path);
        return d && d.localRevision === l.revision && d.remoteRevision === r.revision ? d.choice : void 0;
      },
      onAsk: (c) => asked.set(c.path, c),
      cloudWord: this.t("fromCloud"),
      /* The losing version is always kept, whatever the switch says. */
      keepLoser: (path, data, onDisk) => onDisk ? this.backups.save(path, true) : this.backups.saveData(path, data),
      onConflict: (c) => {
        this.decisions?.delete(c.path);
        this.log.add("conflict", c);
      },
      massDeletePercent: this.settings.massDeletePercent,
      massDeleteCount: this.settings.massDeleteCount,
      totalKnown: Object.keys(this.settings.state).length,
      onRemoteBegin: async (list) => {
        if (mode === "parallel") await journal.announce(await remoteNames(list));
        else if (mode === "turns") await this.database.saveMeta(pendingKey, await remoteNames(list));
      },
      onRemoteEnd: async (list) => {
        if (mode === "single") return;
        await journal.announce(await remoteNames(list));
        if (mode === "turns") await this.database.saveMeta(pendingKey, []);
      },
      remoteRevisionIsContentSha256: !this.settings.encrypted && this.cloud.contentSha256,
      storeContentHash: true,
      folderOps: !this.settings.encrypted && raw.capabilities.folderOps ? { remote: journal, local: { stat: (p) => local.stat(p), hasFolder: (p) => this.app.vault.adapter.exists(p) } } : null,
      onPlan: (count) => this.ui?.plan(count),
      onAction: (a) => {
        if (a.kind === "upload" || a.kind === "compare") (this.lastSent || (this.lastSent = /* @__PURE__ */ new Map())).set(a.path, Date.now());
        this.log.add("action", { action: a.kind, path: a.path });
        this.ui?.action(a);
      },
      approveInitial: this.settings.initialized
    };
    let result;
    try {
    result = await runSync(l, r, selectedState, options);
    const approvals = { approveInitial: this.settings.initialized, approveMassDelete: false, approveMassOverwrite: false };
    while (result.approvalRequired) {
      const reason = result.approvalRequired;
      const preview = result.actions.slice(0, 30).map((a) => this.t(a.kind) + ": " + a.path).join("\n");
      const approved = reason === "initial" && this.preApproved || await new ConfirmModal(this.app, this.t).ask(
        this.t(reason) + ". " + this.t("planned", { count: result.actions.length }) + "\n" + preview + (result.actions.length > 30 ? "\n\u2026" : "")
      );
      if (!approved) {
        this.paused = true;
        this.setStatus("confirmationRequired");
        return;
      }
      checkActive();
      if (reason === "initial") approvals.approveInitial = true;
      if (reason === "massDelete") approvals.approveMassDelete = true;
      if (reason === "massOverwrite") approvals.approveMassOverwrite = true;
      result = await runSync(l, r, selectedState, { ...options, ...approvals });
    }
    } finally {
      raw.trusted = false;
      this.needFull = !result || result.errors.length > 0;
      const failed = !result || result.errors.length > 0;
      /* Remembered across restarts, so the next full check can say why. */
      if (failed) this.settings.walkNext = "error";
      else if (journal.cache) delete this.settings.walkNext;
      if (failed) await this.persist();
      if (!failed) this.folderRenamed = false;
      await saveCaches(!result || result.errors.length > 0);
    }
    checkActive();
    this.lastErrors = result.errors;
    this.rememberRejected(result.errors);
    this.updatePending(asked, incremental ? paths : null);
    if (journal.walked) this.log.add("walk", { reason: journal.walkReason });
    for (const e of result.errors.slice(0, 50)) this.log.add("error", e);
    if (!result.approvalRequired && !result.errors.length) {
      this.preApproved = false;
      this.forceFull = false;
      if (fullWalk && this.settings.cloudCopies && raw.capabilities.copies) await pruneVersions(raw, this.settings.cloudCopyDays).catch(() => void 0);
      this.failures = 0;
      this.retryAt = 0;
      this.settings.initialized = true;
      if (!incremental) this.scanned = true;
      if (result.actions.length) this.lastActivity = Date.now();
      await this.queue.acknowledgeMany(snapshot.filter((item) => !incremental || paths.has(item.path)));
      /* A complete run covers queued edits: no second run for them. */
      await this.markTail;
      if (!incremental && !this.pendingCount && this.scheduler) this.scheduler.editDue = null;
      if (!incremental) this.settings.lastPoll = Date.now();
      if (fullWalk && !incremental) this.settings.lastFull = Date.now();
      this.settings.lastSync = Date.now();
      this.setStatus("synced");
    } else {
      this.backoff();
      this.setStatus("pendingErrors", { count: result.errors.length });
    }
    await this.persist();
  }
};

export { TextModal, RecoveryModal, ListModal, scopedStore, filteredStore, VaultSyncDirect };
export default VaultSyncDirect;
