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
// Marks a key whose password change the server hasn't confirmed.
const PENDING_PREFIX = "pending:";
const pendingName = (salt: string) => PENDING_PREFIX + salt;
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

/** A password change that the server was asked for, until its reply. */
export interface PendingChange {
  /** The new salt. */
  salt: string;
  userId: string;
  /** The salt that the change replaces. The server refuses it at any other. */
  from: string;
  sentAt: number;
  /** The user has been told that it didn't happen. */
  isSettled?: boolean;
}

/**
 * Stores the key of a password change before the server is asked for it, so that
 * it isn't lost if the reply is. No tab drops it until it's adopted, discarded
 * or forgotten. Call it again when the change is sent again.
 */
export async function addPendingKey({
  key,
  ...change
}: PendingChange & { key: CryptoKey }) {
  // First, so that no tab finds the key without it.
  await cryptoStore.setItem(pendingName(change.salt), change);
  await addKey(change.salt, key);
}

/** The user's password changes whose outcome isn't known on this device. */
export async function listPendingChanges(userId: string) {
  const changes: PendingChange[] = [];
  for (const name of await cryptoStore.keys()) {
    if (!name.startsWith(PENDING_PREFIX)) continue;
    const change = await cryptoStore.getItem<PendingChange>(name);
    if (change?.userId === userId) changes.push(change);
  }
  return changes;
}

/** Notes that the user has been told that a change didn't happen. */
export async function settlePendingChange(change: PendingChange) {
  const settled: PendingChange = { ...change, isSettled: true };
  await cryptoStore.setItem(pendingName(change.salt), settled);
}

/** Makes the key of a change an ordinary one, which can be dropped if unused. */
export async function forgetPendingChange(salt: string) {
  await cryptoStore.removeItem(pendingName(salt));
}

/** Removes the key of a password change that the server has refused. */
export async function discardPendingKey(salt: string) {
  keys.delete(salt);
  await cryptoStore.removeItem(itemName(salt));
  await cryptoStore.removeItem(pendingName(salt));
}

async function storeAsCurrent(salt: string, key: CryptoKey) {
  await cryptoStore.setItem("key", key);
  await cryptoStore.setItem("salt", fromBase64(salt));
  // Last, so that at any time either this or the salt protects the key.
  await cryptoStore.removeItem(pendingName(salt));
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
  if (!(await isKeyStored(salt))) await addKey(salt, key);
}

/**
 * The salts of the stored keys, except those that a password change has added
 * and that aren't confirmed.
 */
async function listStoredSalts() {
  const names = await cryptoStore.keys();
  const items = new Set(names);
  return names
    .filter((name) => name.startsWith(ITEM_PREFIX))
    .map((name) => name.slice(ITEM_PREFIX.length))
    .filter((salt) => !items.has(pendingName(salt)));
}

/** Reads every stored key, without making one current. */
export async function loadKeys() {
  await keepStoredKey();
  for (const salt of await listStoredSalts()) {
    const key = await cryptoStore.getItem<CryptoKey>(itemName(salt));
    if (key) keys.set(salt, key);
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
  await storeAsCurrent(saltText, key);
  current = { key, salt: saltText };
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

/** Whether any tab has stored a key for the salt. */
export async function isKeyStored(salt: string) {
  return !!(await cryptoStore.getItem(itemName(salt)));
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
 * A key that another tab may have added. It isn't added to the ones in memory,
 * so that hasKeyFor() still tells that this tab has to look for the current key.
 */
async function findStoredKey(salt: string) {
  // After forgetKeys() nothing may be decrypted any more.
  if (!keys.size) return null;
  return cryptoStore.getItem<CryptoKey>(itemName(salt)).catch(() => null);
}

/**
 * Decrypts an entry with the key for its salt.
 *
 * @throws UnknownKeyError if there is no key for its salt.
 */
export async function decryptEntry({ ciphertext, iv, salt }: EncryptedEntry) {
  const key = keys.get(salt) ?? (await findStoredKey(salt));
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

interface AdoptOptions {
  /** Whether something newer decides about the key now. */
  isOvertaken?(): boolean;
}

/**
 * Makes the stored key for a salt the current one, for example because another
 * tab added it.
 *
 * @returns False if no key is stored for the salt, or if this was overtaken.
 */
export async function adoptKeyFor(
  salt: string,
  { isOvertaken = () => false }: AdoptOptions = {}
) {
  await keepStoredKey();
  const key = await cryptoStore.getItem<CryptoKey>(itemName(salt));
  const storedSalt = await getStoredSalt();
  if (!key || isOvertaken()) return false;
  // Writing what's already stored could undo a change or a logout that another
  // tab is making.
  if (storedSalt !== salt) await storeAsCurrent(salt, key);
  if (isOvertaken()) return false;
  keys.set(salt, key);
  current = { key, salt };
  return true;
}

/** Whether any key is stored that dropUnusedKeys() could remove. */
export async function hasEarlierKeys() {
  const storedSalt = await getStoredSalt();
  return (await listStoredSalts()).some((salt) => salt !== storedSalt);
}

/**
 * Removes the keys that no entry needs, except the current one and those of
 * password changes that aren't confirmed.
 *
 * @returns The keys that were removed, by salt, for restoreKeys().
 */
export async function dropUnusedKeys(saltsInUse: Set<string>) {
  const dropped = new Map<string, CryptoKey>();
  const storedSalts = await listStoredSalts();
  // Another tab may have made a different key current. Read after listing, so
  // that a key it added before the list was made is known to be in use.
  const storedSalt = await getStoredSalt();
  for (const salt of storedSalts) {
    const key = await cryptoStore.getItem<CryptoKey>(itemName(salt));
    if (saltsInUse.has(salt)) continue;
    if (salt === storedSalt || salt === currentSalt()) continue;
    if (key) dropped.set(salt, key);
    await cryptoStore.removeItem(itemName(salt));
    keys.delete(salt);
  }
  return dropped;
}

/** Puts back those of the dropped keys that turn out to be in use. */
export async function restoreKeys(
  dropped: Map<string, CryptoKey>,
  saltsInUse: Set<string>
) {
  for (const [salt, key] of dropped) {
    if (saltsInUse.has(salt)) await storeAgain(salt, key);
  }
}

/**
 * Stores the key for a salt again if another tab has dropped it. That tab can't
 * know that this one still encrypts with it, so call this for everything that
 * is encrypted and stored.
 */
export async function keepKeyStored(salt: string) {
  const key = keys.get(salt);
  if (key) await storeAgain(salt, key);
}

async function storeAgain(salt: string, key: CryptoKey) {
  if (await isKeyStored(salt)) return;
  // Without a current key, the keys were removed on purpose, as by a logout.
  if (await getStoredSalt()) await addKey(salt, key);
}
