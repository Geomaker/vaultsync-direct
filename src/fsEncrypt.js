import { mapLimit } from "./pool.js";
var encoder = new TextEncoder();
var decoder = new TextDecoder("utf-8", { fatal: true });
var bytes = (value) => new Uint8Array(value).buffer;
var random = (length) => crypto.getRandomValues(new Uint8Array(length));
function encode(value) {
  let result = "";
  for (const byte of value) result += String.fromCharCode(byte);
  return btoa(result).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function decode(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid encrypted data");
  return Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
}
async function seal(key, data) {
  const iv = random(12);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: bytes(iv) }, key, bytes(data)));
  const result = new Uint8Array(iv.length + cipher.length);
  result.set(iv);
  result.set(cipher, iv.length);
  return result;
}
async function open(key, data) {
  if (data.length < 28) throw new Error("Invalid encrypted data");
  return new Uint8Array(await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes(data.slice(0, 12)) },
    key,
    bytes(data.slice(12))
  ));
}
async function passwordKey(password, salt) {
  if (!password || salt.length !== 16) throw new Error("Invalid password or salt");
  const material = await crypto.subtle.importKey("raw", bytes(encoder.encode(password)), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: bytes(salt), iterations: 6e5, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}
async function aesKey(raw) {
  if (raw.length !== 32) throw new Error("Invalid key");
  return crypto.subtle.importKey("raw", bytes(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function createEncryption(password) {
  const master = random(32), salt = random(16), recovery = random(32);
  const envelope = {
    version: 1,
    salt: encode(salt),
    passwordKey: encode(await seal(await passwordKey(password, salt), master)),
    recoveryKey: encode(await seal(await aesKey(recovery), master))
  };
  return { envelope, recovery: encode(recovery), openStore: (store) => EncryptedStore.fromMaster(store, master) };
}
async function unlockEncryption(store, envelope, credentials) {
  if (envelope.version !== 1) throw new Error("Unsupported encryption version");
  const key = "password" in credentials ? await passwordKey(credentials.password, decode(envelope.salt)) : await aesKey(decode(credentials.recovery));
  const master = await open(key, decode("password" in credentials ? envelope.passwordKey : envelope.recoveryKey));
  return EncryptedStore.fromMaster(store, master);
}
var EncryptedStore = class _EncryptedStore {
  constructor(store, contentKey, nameKey) {
    this.store = store;
    this.contentKey = contentKey;
    this.nameKey = nameKey;
    this.knownPaths = /* @__PURE__ */ new Map();
  }
  static async fromMaster(store, master) {
    if (master.length !== 32) throw new Error("Invalid master key");
    const material = await crypto.subtle.importKey("raw", bytes(master), "HKDF", false, ["deriveKey"]);
    const derive = (label, algorithm, usages) => crypto.subtle.deriveKey({
      name: "HKDF",
      hash: "SHA-256",
      salt: new ArrayBuffer(0),
      info: bytes(encoder.encode(label))
    }, material, algorithm, false, usages);
    const [content, names] = await Promise.all([
      derive("vaultsync-content-v1", { name: "AES-GCM", length: 256 }, ["encrypt", "decrypt"]),
      derive("vaultsync-names-v1", { name: "HMAC", hash: "SHA-256" }, ["sign"])
    ]);
    return new _EncryptedStore(store, content, names);
  }
  async name(path) {
    const signature = await crypto.subtle.sign("HMAC", this.nameKey, bytes(encoder.encode(path)));
    return encode(new Uint8Array(signature));
  }
  /** Reconstruct opaque names from previously confirmed local paths. */
  async primePaths(paths) {
    for (let i = 0; i < paths.length; i += 32) {
      const batch = paths.slice(i, i + 32);
      await Promise.all(batch.map(async (path) => {
        this.knownPaths.set(await this.name(path), path);
      }));
    }
  }
  async unpack(data, name) {
    const plain = await open(this.contentKey, data);
    if (plain.length < 4) throw new Error("Invalid encrypted file");
    const length = new DataView(bytes(plain)).getUint32(0);
    if (length > plain.length - 4) throw new Error("Invalid encrypted file");
    const path = decoder.decode(plain.slice(4, 4 + length));
    if (await this.name(path) !== name) throw new Error("Encrypted path mismatch");
    return { path, content: plain.slice(4 + length) };
  }
  async list() {
    const entries = await this.store.list();
    return mapLimit(entries, 6, async (entry) => {
      let path = this.knownPaths.get(entry.path);
      if (path === void 0) {
        path = (await this.unpack(await this.store.read(entry.path, entry.revision), entry.path)).path;
        this.knownPaths.set(entry.path, path);
      }
      return { path, revision: entry.revision, size: entry.size };
    });
  }
  async stat(path) {
    const entry = await this.store.stat(await this.name(path));
    return entry ? { path, revision: entry.revision, size: entry.size } : null;
  }
  async read(path, expected) {
    const name = await this.name(path);
    const decoded = await this.unpack(await this.store.read(name, expected), name);
    if (decoded.path !== path) throw new Error("Encrypted path mismatch");
    return decoded.content;
  }
  async write(path, content, expected, meta) {
    const name = await this.name(path), encoded = encoder.encode(path);
    const plain = new Uint8Array(4 + encoded.length + content.length);
    new DataView(plain.buffer).setUint32(0, encoded.length);
    plain.set(encoded, 4);
    plain.set(content, 4 + encoded.length);
    const entry = await this.store.write(name, await seal(this.contentKey, plain), expected, meta);
    return { path, revision: entry.revision };
  }
  async editTime(path) {
    return this.store.editTime?.(await this.name(path));
  }
  async trash(path, expected) {
    await this.store.trash(await this.name(path), expected);
  }
};
async function copyAndVerify(source, destination) {
  if ((await destination.list()).length) throw new Error("Destination must be empty");
  const entries = await source.list();
  for (const entry of entries) {
    const content = await source.read(entry.path, entry.revision);
    const written = await destination.write(entry.path, content, null);
    const verified = await destination.read(entry.path, written.revision);
    if (content.length !== verified.length || !content.every((v, i) => v === verified[i]))
      throw new Error("Copy verification failed");
  }
  const final = await source.list();
  const revisions = new Map(final.map((e) => [e.path, e.revision]));
  if (final.length !== entries.length || entries.some((e) => revisions.get(e.path) !== e.revision))
    throw new Error("Source changed during copy");
}

export { encoder, decoder, bytes, random, encode, decode, seal, open, passwordKey, aesKey, createEncryption, unlockEncryption, EncryptedStore, copyAndVerify };
