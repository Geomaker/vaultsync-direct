import { bytes } from "./fsEncrypt.js";
/** Ordered async map with bounded parallelism; stops taking work after a failure. */
async function mapLimit(items, limit, fn) {
  const result = new Array(items.length);
  let next = 0, failed = false;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        result[i] = await fn(items[i]);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  }));
  return result;
}
/** Bound the bytes held in memory; an oversized file runs alone. */
function byteBudget(max) {
  let used = 0;
  const waiting = [];
  return async (bytes, task) => {
    const cost = Math.min(max, Math.max(1, bytes));
    while (used + cost > max) await new Promise((r) => waiting.push(r));
    used += cost;
    try {
      return await task();
    } finally {
      used -= cost;
      waiting.splice(0).forEach((r) => r());
    }
  };
}

export { mapLimit, byteBudget };
