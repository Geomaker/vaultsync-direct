/** Returns undefined when the platform does not report the connection type. */
function meteredNetwork() {
  const c = navigator.connection;
  if (c?.saveData || c?.type === "cellular") return true;
  return c?.type === "wifi" || c?.type === "ethernet" ? false : void 0;
}

export { meteredNetwork };
