import * as obsidian from "obsidian";
import { shouldSyncPath } from "./syncPaths.js";

var ObsidianStore = class {
  constructor(app, rules = {}, backups = null, onOwn = null) {
    this.onOwn = onOwn;
    this.backups = backups;
    this.app = app;
    this.rules = rules;
    this.folderTail = Promise.resolve();
  }
  valid(path) {
    if (!shouldSyncPath(path, this.rules)) throw new Error("Excluded or invalid path.");
  }
  async stat(path) {
    this.valid(path);
    const stat = await this.app.vault.adapter.stat(path);
    return stat?.type === "file" ? { path, revision: `${stat.mtime}:${stat.size}` } : null;
  }
  async guard(path, expected) {
    if (((await this.stat(path))?.revision ?? null) !== expected) throw new Error("Local file changed.");
  }
  async list() {
    const entries = [], folders = [""];
    while (folders.length) {
      const folder = folders.pop();
      const listing = await this.app.vault.adapter.list(folder || "/");
      for (const dir of listing.folders) {
        if (shouldSyncPath(dir, this.rules) || this.rules.include?.some((p) => p.startsWith(dir + "/"))) folders.push(dir);
      }
      const files = listing.files.filter((file) => shouldSyncPath(file, this.rules));
      this.walk?.(0, 1);
      /* Real disk metadata, not the Obsidian index: other programs may have changed files. */
      for (let i = 0; i < files.length; i += 32) {
        const chunk = await Promise.all(files.slice(i, i + 32).map((file) => this.stat(file)));
        if (chunk.includes(null)) throw new Error("Incomplete local listing.");
        entries.push(...chunk);
        this.walk?.(chunk.length);
        if (i + 32 < files.length) await new Promise((r) => setTimeout(r, 0));
      }
    }
    return entries;
  }
  async read(path, expected) {
    await this.guard(path, expected);
    const content = await this.app.vault.adapter.readBinary(path);
    await this.guard(path, expected);
    return new Uint8Array(content);
  }
  ensureParents(path) {
    const operation = this.folderTail.then(async () => {
      const parts = path.split("/");
      for (let i = 1; i < parts.length; i++) {
        const parent = parts.slice(0, i).join("/");
        if (!await this.app.vault.adapter.exists(parent)) await this.app.vault.adapter.mkdir(parent);
      }
    });
    this.folderTail = operation.catch(() => void 0);
    return operation;
  }
  async write(path, content, expected) {
    this.valid(path);
    await this.ensureParents(path);
    await this.guard(path, expected);
    if (expected !== null) {
      await this.backups?.save(path);
      await this.guard(path, expected);
    }
    const data = new Uint8Array(content).buffer;
    const file = this.app.vault.getAbstractFileByPath(path);
    /* Announced before writing: Obsidian raises its event while the write is still running. */
    const done = this.onOwn?.(path);
    try {
      if (file instanceof obsidian.TFile) await this.app.vault.modifyBinary(file, data);
      else if (file) throw new Error("Path is a folder.");
      else await this.app.vault.createBinary(path, data);
      const entry = await this.stat(path);
      if (!entry) throw new Error("Local write could not be verified.");
      done?.(entry.revision);
      return entry;
    } catch (error) {
      done?.(void 0);
      throw error;
    }
  }
  async trash(path, expected) {
    await this.guard(path, expected);
    await this.backups?.save(path);
    await this.guard(path, expected);
    const file = this.app.vault.getAbstractFileByPath(path);
    const done = this.onOwn?.(path);
    let removed = false;
    try {
      removed = file instanceof obsidian.TFile && !!await this.app.fileManager.trashFile(file);
    } finally {
      done?.(removed ? null : void 0);
    }
    if (!removed) throw new Error("Local trash unavailable; file preserved.");
  }
};

export { ObsidianStore };
