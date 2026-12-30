/*
 * Common storage contract. The sync engine, journal and encryption use only this,
 * so another cloud is added by implementing it.
 *
 * Required: list(), stat(path), read(path, rev), write(path, bytes, rev|null), trash(path, rev)
 * Journal:  listFolder(path, allow404), download(path), put(path, bytes), remove(path), root
 * Optional: move(from, to, rev) when capabilities.move
 */
const DEFAULT_CAPABILITIES = {
  id: "unknown",
  move: false,
  folders: true,
  hash: null,
  conditionalWrite: false,
  minPollMs: 6e4,
  maxConcurrency: 4
};
const capabilitiesOf = (store) => ({ ...DEFAULT_CAPABILITIES, ...store.capabilities });
export { DEFAULT_CAPABILITIES, capabilitiesOf };
