/** Poll more often right after activity, less often when idle. */
function pollInterval(base, now, lastActivity, minMs) {
  const idle = now - lastActivity;
  if (idle < 10 * 6e4) return Math.max(minMs, base / 2);
  if (idle > 60 * 6e4) return Math.max(minMs, base * 3);
  return Math.max(minMs, base);
}
export { pollInterval };
