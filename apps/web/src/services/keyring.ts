// The keys that entries are encrypted with, each found by its salt, so that an
// entry can be read before and after a password change. Salts, IVs and
// ciphertext are base64 here, as the sync procedures send them.
//
// cryptoStore holds each key in an item of its own, because two tabs writing
// one list would overwrite each other's. Its `key` and `salt` items are the
// current key, which older versions of the app read. Its `owner` item is the
// account that all of them belong to (keysOwner.ts).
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

const OWNER = "owner";
/** The account whose keys this tab uses. Another tab can have changed that. */
let owner: string | null = null;

const keys = new Map<string, CryptoKey>();
let current: { key: CryptoKey; salt: string } | null = null;

const ITEM_PREFIX = "keyring:";
const itemName = (salt: string) => ITEM_PREFIX + salt;
const CHANGE_PREFIX = "change:";
const changeName = (salt: string) => CHANGE_PREFIX + salt;
const toBase64 = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes as Uint8Array).toString("base64");
const fromBase64 = (text: string) =>
  new Uint8Array(Buffer.from(text, "base64"));

/**
 * The id of the user whose keys are stored on this device, or null if none are,
 * or if an older version of the app stored them.
 */
export async function getKeysOwner() {
  return cryptoStore.getItem<string>(OWNER);
}

/** Notes whose keys are stored from now on, by this tab too. */
export async function setKeysOwner(userId: string) {
  await cryptoStore.setItem(OWNER, userId);
  owner = userId;
}

/** Whether the stored keys are still those of the account in this tab. */
const isStillOwner = async () => (await getKeysOwner()) === owner;

/**
 * Stores a key without making it current. The password it was derived from must
 * have been checked, because it replaces any key already stored for the salt.
 *
 * @throws If another account has signed in since, in another tab.
 */
export async function addKey(salt: string, key: CryptoKey) {
  if (!(await isStillOwner())) {
    throw new Error("The keys are another account's");
  }
  await cryptoStore.setItem(itemName(salt), key);
  keys.set(salt, key);
}

/**
 * A password change that this device asked for. Nothing in it can be used to
 * read an entry. It stays until the server has a salt that is neither of these.
 */
export interface PasswordChange {
  userId: string;
  /** The salt that the change replaces. The server refuses it at any other. */
  from: string;
  /** The new salt. */
  salt: string;
  /** Why it certainly didn't happen, for the user. */
  refusal?: {
    reason: string;
    /** The entry that the reason is about. */
    entryId?: string;
  };
  /** What the user was told and has dismissed. */
  dismissed?: "unknown" | "changed";
  /** The server has said that it's done. The session here can be older. */
  isConfirmed?: boolean;
  /** Another change from the same salt may have been carried out instead. */
  isOneOfSeveral?: boolean;
}

/** Stores a password change, in place of what is stored about it. */
export async function saveChange(change: PasswordChange) {
  await cryptoStore.setItem(changeName(change.salt), change);
}

/** Changes what is stored about a password change, unless it was removed. */
export async function updateChange(
  salt: string,
  fields: Partial<PasswordChange>
) {
  const change = await cryptoStore.getItem<PasswordChange>(changeName(salt));
  if (change) await saveChange({ ...change, ...fields });
}

/** The password changes that a user asked for on this device. */
export async function listChanges(userId: string) {
  const changes: PasswordChange[] = [];
  for (const name of await cryptoStore.keys()) {
    if (!name.startsWith(CHANGE_PREFIX)) continue;
    const change = await cryptoStore.getItem<PasswordChange>(name);
    if (change?.userId === userId) changes.push(change);
  }
  return changes;
}

/** Forgets a password change. Its key can then be dropped if it's unused. */
export async function removeChange(salt: string) {
  await cryptoStore.removeItem(changeName(salt));
}

/**
 * Stores a password change and its key before the server is asked for it, so
 * that the key isn't lost if the reply is. No tab drops it before the change is
 * removed.
 */
export async function addPendingKey(change: PasswordChange, key: CryptoKey) {
  // First, so that no tab finds the key without it.
  await saveChange(change);
  await addKey(change.salt, key);
}

/** Removes a key, such as that of a password change that didn't happen. */
export async function discardKey(salt: string) {
  keys.delete(salt);
  await cryptoStore.removeItem(itemName(salt));
}

async function storeAsCurrent(salt: string, key: CryptoKey) {
  await cryptoStore.setItem("key", key);
  await cryptoStore.setItem("salt", fromBase64(salt));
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
 * The salts of the stored keys, except those of password changes that are still
 * stored, which may not have happened yet.
 */
async function listStoredSalts() {
  const names = await cryptoStore.keys();
  const items = new Set(names);
  return names
    .filter((name) => name.startsWith(ITEM_PREFIX))
    .map((name) => name.slice(ITEM_PREFIX.length))
    .filter((salt) => !items.has(changeName(salt)));
}

/** The salts of all stored keys, whatever they are for. */
export async function listAllSalts() {
  const salts = (await cryptoStore.keys())
    .filter((name) => name.startsWith(ITEM_PREFIX))
    .map((name) => name.slice(ITEM_PREFIX.length));
  const storedSalt = await getStoredSalt();
  return [...new Set(storedSalt ? [...salts, storedSalt] : salts)];
}

/**
 * Removes the keys for all other salts from this device and this tab. What is
 * stored about password changes stays, for the user who asked for them.
 */
export async function removeKeysExcept(salts: Set<string>) {
  const storedSalt = await getStoredSalt();
  for (const salt of await listAllSalts()) {
    if (!salts.has(salt)) await discardKey(salt);
  }
  if (!storedSalt || salts.has(storedSalt)) return;
  // In this order, so that the salt still tells of the key if it's interrupted.
  await cryptoStore.removeItem("key");
  await cryptoStore.removeItem("salt");
}

/**
 * Removes every key from this device, and all that is stored with them. Only
 * password changes of other users stay whose end isn't known: they have no key
 * in them, and those users still have to be told which password may be valid.
 *
 * @param options.userId Who is known already, or has agreed to lose it.
 */
export async function removeAllKeys({ userId }: { userId?: string | null }) {
  const kept = await findUntoldChanges(userId).catch(() => new Set<string>());
  if (!kept.size) return cryptoStore.clear();
  // First, because no tab puts a key back without them.
  await cryptoStore.removeItem("key");
  await cryptoStore.removeItem("salt");
  for (const name of await cryptoStore.keys()) {
    if (!kept.has(name)) await cryptoStore.removeItem(name);
  }
}

/** The items of password changes of others that may have been carried out. */
async function findUntoldChanges(userId?: string | null) {
  const names = new Set<string>();
  for (const name of await cryptoStore.keys()) {
    if (!name.startsWith(CHANGE_PREFIX)) continue;
    const change = await cryptoStore.getItem<PasswordChange>(name);
    if (!change || change.userId === userId) continue;
    if (!change.refusal && !change.isConfirmed) names.add(name);
  }
  return names;
}

/** Reads every stored key, without making one current. */
export async function loadKeys() {
  owner = await getKeysOwner();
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
  owner = null;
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

/**
 * Encrypts a new version of an entry's text, with a new `contentId`.
 *
 * @param plaintext The text.
 * @param options.typedAt When it was typed, if that isn't now.
 */
export async function encryptEntry(
  plaintext: string,
  { typedAt = new Date().toISOString() } = {}
) {
  const encrypted = await encryptWithCurrentKey(plaintext);
  return { ...encrypted, contentId: createContentId(typedAt) };
}

/**
 * Makes an id for a version of a text: the time of typing in milliseconds, and
 * then a random part. An entry's `updatedAt` also changes with its status, but
 * the `contentId` stays with the text, on every device.
 */
const createContentId = (typedAt: string) =>
  `${Date.parse(typedAt)}-${crypto.randomUUID()}`;

/**
 * When the text of an entry was typed. For one from an older version of the
 * app, that is when the entry last changed.
 *
 * @returns The time in milliseconds.
 */
export function typedTime(entry: { contentId: string; updatedAt: string }) {
  const [, time] = entry.contentId.match(/^(\d{13})-/) ?? [];
  return time ? Number(time) : Date.parse(entry.updatedAt);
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

interface PreviousPassword {
  password: string;
  salt: string;
  /** Entries encrypted with its key, to check the password with. */
  samples: { ciphertext: string; iv: string }[];
}

/**
 * Adds the key of an earlier password, without making it current.
 *
 * @returns False, having added nothing, if the key decrypts none of the
 *   samples. One is enough, because another can be damaged.
 */
export async function addPreviousPassword({
  password,
  salt,
  samples,
}: PreviousPassword) {
  const key = await deriveKey(password, fromBase64(salt));
  for (const { ciphertext, iv } of samples) {
    try {
      await decrypt(fromBase64(ciphertext), fromBase64(iv), key);
    } catch {
      continue;
    }
    await addKey(salt, key);
    return true;
  }
  return false;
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
 * password changes that are still stored.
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
  // The keys were removed on purpose: without a current key by a logout, and
  // otherwise because another account has signed in.
  if (!(await getStoredSalt()) || !(await isStillOwner())) return;
  await addKey(salt, key);
}
