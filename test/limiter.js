const assert = require("assert"), { Limiter } = require("./bundle.js");
(async () => {
  let clock = 0; const starts = [];
  const l = new Limiter(8, async (ms) => { await null; clock += ms; }, () => clock);
  let first = true;
  const t = l.wrap(async () => { starts.push(clock); if (first) { first = false; return { status: 429, retryAfter: 10 }; } return { status: 200 }; });
  await t({ method: "GET" }); await t({ method: "GET" });
  assert(starts.slice(1).every((s) => s >= 1e4), starts.join());
  l.pausedUntil = clock + 5e3; const at = clock;
  await Promise.all([1, 2, 3].map(() => t({ method: "GET" })));
  assert(starts.slice(-3).every((s) => s >= at + 5e3));
  console.log("limiter checks passed");
})().catch((e) => { console.error(e); process.exit(1); });
