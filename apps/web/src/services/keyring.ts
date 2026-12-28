// The keys that entries are encrypted with, each found by its salt, so that an
// entry can be read before and after a password change. Salts, IVs and
// ciphertext are base64 here, as the sync procedures send them.
//
// cryptoStore holds each key in an item of its own, because two tabs writing
// one list would overwrite each other's. Its `key` and `salt` items are the
// current key, which older versions of the app read.
import { decrypt, deriveKey, encrypt } from "./cipher";
import { cryptoStore } from "./localForage";

type EncryptedEntry = { ciphertext: string; iv: string; salt: string };

/** No key for an entry's salt, as opposed to one that fails to decrypt it. */
export class UnknownKeyError extends Error {
  name = "UnknownKeyError";

  constructor() {
    super("No key for this entry's salt");
  }
}

const keys = new Map<string, CryptoKey>();
let current: { key: CryptoKey; salt: string } | null = null;

const ITEM_PREFIX = "keyring:";
const itemName = (salt: string) => ITEM_PREFIX + salt;
const toBase64 = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes as Uint8Array).toString("base64");
const fromBase64 = (text: string) =>
  new Uint8Array(Buffer.from(text, "base64"));

/**
 * Stores a key without making it current. The password it was derived from must
 * have been checked, because it replaces any key already stored for the salt.
 */
export async function addKey(salt: string, key: CryptoKey) {
  await cryptoStore.setItem(itemName(salt), key);
  keys.set(salt, key);
}

async function writeCurrentKey(salt: string, key: CryptoKey) {
  await cryptoStore.setItem("key", key);
  await cryptoStore.setItem("salt", fromBase64(salt));
  current = { key, salt };
}

/** The salt of the stored current key in base64, or null if there is none. */
export async function getStoredSalt() {
  const salt = await cryptoStore.getItem<Uint8Array>("salt");
  return salt && toBase64(salt);
}

// Puts the `key` and `salt` items in the keyring, for an older version of the
// app writes only those. It may be writing them now, `key` first, so reading
// `salt` on both sides of `key` rules out the old key with the new salt. The
// new key with the old salt can still be read, so this never replaces a key,
// while a key from a password that was just checked does.
async function keepStoredKey() {
  const salt = await getStoredSalt();
  const key = await cryptoStore.getItem<CryptoKey>("key");
  if (!salt || !key || salt !== (await getStoredSalt())) return;
  if (!(await cryptoStore.getItem(itemName(salt)))) await addKey(salt, key);
}

/** Reads every stored key, without making one current. */
export async function loadKeys() {
  await keepStoredKey();
  for (const name of await cryptoStore.keys()) {
    if (!name.startsWith(ITEM_PREFIX)) continue;
    const key = await cryptoStore.getItem<CryptoKey>(name);
    if (key) keys.set(name.slice(ITEM_PREFIX.length), key);
  }
}

/**
 * Stores a key and makes it the current one, keeping the earlier keys. It
 * replaces any key already stored for the salt, so the password it was derived
 * from must have been checked.
 *
 * @returns The salt in base64, which the other functions know the key by.
 */
export async function saveKey(key: CryptoKey, salt: Uint8Array) {
  const saltText = toBase64(salt);
  await keepStoredKey();
  // First, so that the salt has its key before another tab can read it.
  await addKey(saltText, key);
  await writeCurrentKey(saltText, key);
  return saltText;
}

/** Leaves no key to encrypt with. The keys can still decrypt. */
export function unsetCurrentKey() {
  current = null;
}

/** Forgets every key that is in memory. */
export function forgetKeys() {
  keys.clear();
  current = null;
}

export function getCurrentKey() {
  return current;
}

/** The salt of the current key in base64, or null if no key is current. */
export function currentSalt() {
  return current?.salt ?? null;
}

export function hasKeyFor(salt: string) {
  return keys.has(salt);
}

function requireCurrentKey() {
  if (!current) throw new Error("No key provided");
  return current;
}

async function encryptWithCurrentKey(plaintext: string) {
  // Read once, so the salt is the key's even if the current key changes.
  const { key, salt } = requireCurrentKey();
  const { ciphertext, iv } = await encrypt(plaintext, key);
  return { ciphertext: toBase64(ciphertext), iv: toBase64(iv), salt };
}

/** Encrypts a new version of an entry's text, with a new `contentId`. */
export async function encryptEntry(plaintext: string) {
  const encrypted = await encryptWithCurrentKey(plaintext);
  return { ...encrypted, contentId: crypto.randomUUID() };
}

/**
 * Decrypts an entry with the key for its salt.
 *
 * @throws UnknownKeyError if there is no key for its salt.
 */
export async function decryptEntry({ ciphertext, iv, salt }: EncryptedEntry) {
  const key = keys.get(salt);
  if (!key) throw new UnknownKeyError();
  return decrypt(fromBase64(ciphertext), fromBase64(iv), key);
}

/**
 * Encrypts an entry with the current key in place of an earlier one. The text
 * is the same version, so the entry keeps its `contentId`.
 *
 * @returns The entry itself if it already has the current salt, and otherwise
 *   only its new `ciphertext`, `iv` and `salt`.
 */
export async function reencryptEntry(entry: EncryptedEntry) {
  if (entry.salt === currentSalt()) return entry;
  return encryptWithCurrentKey(await decryptEntry(entry));
}

/**
 * Adds the key of an earlier password, without making it current.
 *
 * @param sample An entry encrypted with that key, to check the password.
 * @returns False, having added nothing, if the key doesn't decrypt the sample.
 */
export async function addPreviousPassword(
  password: string,
  salt: string,
  sample: { ciphertext: string; iv: string }
) {
  const key = await deriveKey(password, fromBase64(salt));
  try {
    await decrypt(fromBase64(sample.ciphertext), fromBase64(sample.iv), key);
  } catch {
    return false;
  }
  await addKey(salt, key);
  return true;
}

/**
 * Makes the stored key for a salt the current one, for example because another
 * tab added it.
 *
 * @returns False if no key is stored for the salt.
 */
export async function adoptKeyFor(salt: string) {
  await keepStoredKey();
  const key = await cryptoStore.getItem<CryptoKey>(itemName(salt));
  if (!key) return false;
  keys.set(salt, key);
  // Writing what's already stored could undo a change or a logout that another
  // tab is making.
  if ((await getStoredSalt()) === salt) current = { key, salt };
  else await writeCurrentKey(salt, key);
  return true;
}

/** Removes the keys that no entry needs, except the current one. */
export async function dropUnusedKeys(saltsInUse: Set<string>) {
  const names = await cryptoStore.keys();
  // Another tab may have made a different key current. Read after listing, so
  // that a key it added before the list was made is known to be in use.
  const storedSalt = await getStoredSalt();
  for (const name of names) {
    if (!name.startsWith(ITEM_PREFIX)) continue;
    const salt = name.slice(ITEM_PREFIX.length);
    if (saltsInUse.has(salt)) continue;
    if (salt === storedSalt || salt === currentSalt()) continue;
    await cryptoStore.removeItem(name);
    keys.delete(salt);
  }
}
