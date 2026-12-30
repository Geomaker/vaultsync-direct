/** A long look through files that can report progress and be stopped. */
class Cancelled extends Error {
  constructor() {
    super("Stopped.");
  }
}
class Job {
  constructor(onUpdate) {
    this.onUpdate = onUpdate;
    this.cancelled = false;
    this.found = { local: 0, cloud: 0, folders: 0, done: 0, total: 0 };
  }
  cancel() {
    this.cancelled = true;
  }
  check() {
    if (this.cancelled) throw new Cancelled();
  }
  /** side: "local" | "cloud"; called by stores while listing. */
  walker(side) {
    return (files, folders = 0) => {
      this.check();
      this.found[side] += files;
      this.found.folders += folders;
      this.onUpdate?.(this.found);
    };
  }
  progress(done, total) {
    this.found.done = done;
    this.found.total = total;
    this.onUpdate?.(this.found);
  }
}
export { Job, Cancelled };
