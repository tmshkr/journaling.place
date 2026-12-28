import { store } from "src/store";
import { setModal } from "src/store/modal";
import {
  NetworkStatus,
  setNetworkStatus,
  setWaitingForServer,
} from "src/store/network";
import * as cipher from "src/services/cipher";
import {
  addKey,
  adoptKeyFor,
  decryptEntry,
  forgetKeys,
  getCurrentKey,
  getStoredSalt,
  loadKeys,
  saveKey,
  unsetCurrentKey,
} from "src/services/keyring";
import { rpc, resetRpc } from "src/services/rpc";
import type { SyncEntry } from "common/sync/schemas.ts";
import { toArrayBuffer } from "src/utils/buffer";
import { clearJournals } from "src/services/journal";
import { setOpenFailed } from "src/services/sync/ready";
import { waitForSaves } from "src/services/unsaved";
import { getSessionUser, refreshSession } from "src/services/authClient";

// It brings RxDB along, which a visitor who isn't signed in doesn't need.
const loadAccount = () => import("src/services/sync/account");

export function isKeySet() {
  return !!getCurrentKey();
}

export function clearKey() {
  forgetKeys();
}

function getServerSalt() {
  const salt = getSessionUser()?.salt;
  return salt ? Buffer.from(salt.data).toString("base64") : null;
}

let latestSetKey = 0;
/** The user that setKey() was last called for. */
let lastUserId: string | null = null;
/** The closing of an account, which has to end before one is opened. */
let closing: Promise<unknown> = Promise.resolve();

/** Waits for a time, or until the browser is online again. */
function waitOrOnline(time: number) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      window.removeEventListener("online", finish);
      resolve();
    };
    const timer = setTimeout(finish, time);
    window.addEventListener("online", finish);
  });
}

/**
 * Refreshes the session until that succeeds, waiting longer after each failure
 * but not past the moment the browser is online again. The app shows that it's
 * waiting.
 *
 * @returns False if the user signs out first, or a newer call of setKey takes
 *   over.
 */
async function waitForFreshSession(isOvertaken: () => boolean) {
  for (let delay = 1000; ; delay = Math.min(delay * 2, 30_000)) {
    const refreshed = await refreshSession();
    if (isOvertaken() || !getSessionUser()) return false;
    if (refreshed) return true;
    store.dispatch(setWaitingForServer(true));
    await waitOrOnline(delay);
    if (isOvertaken() || !getSessionUser()) return false;
  }
}

interface SetKeyOptions {
  /** The current key isn't the server's, whatever the session here says. */
  isStale?: boolean;
}

/**
 * Closes the entries of the user who was signed in until now, and forgets the
 * keys and what was decrypted. What is stored stays on this device.
 */
export async function closeJournal() {
  latestSetKey++;
  await closeEntries();
}

function closeEntries() {
  // At once, so that the next user never sees them.
  clearJournals();
  store.dispatch(setModal({ isVisible: false }));
  store.dispatch(setWaitingForServer(false));
  const closed = closing.then(async () => {
    // The editor saves what it still has when it closes, with the old key.
    await waitForSaves();
    forgetKeys();
    const { stopAccount } = await loadAccount();
    await stopAccount();
    // The connection keeps the session that it was opened with.
    resetRpc().catch(() => {});
    lastUserId = null;
  });
  closing = closed.catch(() => {});
  return closed;
}

/**
 * Makes the key for the server's salt the current one and opens the account's
 * entries, or asks for the password if this device doesn't have that key. If
 * that fails, it's tried again in the background, and writes fail until then.
 */
export async function setKey({ isStale = false }: SetKeyOptions = {}) {
  if (!getSessionUser()) {
    throw new Error("No user session available");
  }

  const call = ++latestSetKey;
  const isOvertaken = () => call !== latestSetKey;

  async function attempt() {
    try {
      await findKey({ isStale, isOvertaken });
      return true;
    } catch (error) {
      if (isOvertaken()) return true;
      console.error("Unable to open the entries", (error as Error)?.name);
      setOpenFailed(error as Error);
      store.dispatch(setNetworkStatus(NetworkStatus.failed));
      return false;
    }
  }

  async function keepTrying() {
    for (let delay = 1000; ; delay = Math.min(delay * 2, 30_000)) {
      await waitOrOnline(delay);
      if (isOvertaken() || !getSessionUser()) return;
      if (await attempt()) return;
    }
  }

  if (!(await attempt())) void keepTrying();
}

async function findKey({
  isStale,
  isOvertaken,
}: {
  isStale: boolean;
  isOvertaken: () => boolean;
}) {
  /** Someone else may have signed in, in another tab. */
  async function closeOtherAccount() {
    const userId = getSessionUser()!.id;
    if (lastUserId && lastUserId !== userId) await closeEntries();
    if (!isOvertaken()) lastUserId = userId;
  }

  await closing;
  await closeOtherAccount();
  if (isOvertaken()) return;
  // Nothing may be encrypted while it isn't known which key to use
  unsetCurrentKey();
  await loadKeys();

  const storedSalt = await getStoredSalt();
  let serverSalt = getServerSalt();
  if (isStale || serverSalt !== storedSalt) {
    // The session may be older than a password change that was stored here, so
    // nothing is decided until it has been reloaded.
    const isFresh = await waitForFreshSession(isOvertaken);
    if (isOvertaken()) return;
    if (!isFresh) return void store.dispatch(setWaitingForServer(false));
    await closeOtherAccount();
    if (isOvertaken()) return;
    await loadKeys();
    serverSalt = getServerSalt();
    // The server refuses some calls on a connection from before the change, such
    // as the one that checks a new password. Calls wait for the new connection
    // by themselves.
    if (isStale) resetRpc().catch(() => {});
  }
  if (isOvertaken()) return;
  // A call that this one has overtaken may have been waiting.
  store.dispatch(setWaitingForServer(false));

  // Only a key whose salt the server has may encrypt: with another, nothing
  // could decrypt the entries after a logout. Earlier keys are kept, to decrypt
  // with.
  if (serverSalt) await adoptKeyFor(serverSalt);
  if (isOvertaken()) return;

  if (isKeySet()) {
    store.dispatch(setNetworkStatus(NetworkStatus.pending));
    const { startAccount } = await loadAccount();
    if (isOvertaken()) return;
    await startAccount(getSessionUser()!.id);
  } else {
    store.dispatch(
      setModal({ name: "PasswordInput", isVisible: true, keepOpen: true })
    );
  }
}

export async function createKey(password: string) {
  const user = getSessionUser();
  if (!user) {
    throw new Error("No user session available");
  }

  const salt = user.salt
    ? new Uint8Array(user.salt.data)
    : window.crypto.getRandomValues(new Uint8Array(16));

  const key = await cipher.deriveKey(password, salt);

  if (user.salt) {
    // If user has salt, test the key against the user's most recent
    // journals. One that decrypts proves the password; a single corrupt or
    // stale journal shouldn't reject it (sync reports those separately).
    const testJournals = (await rpc.journal.getTestJournals()).filter(
      (j) => j.ciphertext && j.iv
    );
    if (testJournals.length > 0) {
      let decrypted = false;
      for (const j of testJournals) {
        try {
          await decrypt(
            toArrayBuffer(j.ciphertext!.data),
            new Uint8Array(j.iv!.data),
            key
          );
          decrypted = true;
          break;
        } catch (err) {
          console.error(`Unable to decrypt test journal ${j.id}`, err);
        }
      }
      if (!decrypted) {
        throw new Error("Decryption failed");
      }
    }
  } else {
    // It's a new account, so persist salt to DB
    await rpc.user.setSalt({
      salt: Buffer.from(salt).toJSON(),
    });
  }

  // Persist key and salt to IndexedDB
  await saveKey(key, salt);

  await updateSession();

  store.dispatch(setModal({ name: "PasswordInput", isVisible: false }));
  await setKey();
}

async function updateSession() {
  // Nothing may be encrypted with the old key while reconnecting
  unsetCurrentKey();
  // Update session
  await refreshSession();
  // Reconnect with new session
  await resetRpc();
}

export async function encrypt(plaintext: string, key = getCurrentKey()?.key) {
  if (!key) throw new Error("No key provided");
  return cipher.encrypt(plaintext, key);
}

export async function decrypt(
  ciphertext: ArrayBuffer,
  iv: Uint8Array,
  key = getCurrentKey()?.key
) {
  if (!key) throw new Error("No key provided");
  return cipher.decrypt(ciphertext, iv, key);
}

export async function testPassword(password: string) {
  const salt = getCurrentKey()?.salt;
  if (!salt) throw new Error("No key available");

  const testEncrypted = await encrypt("test");
  const testKey = await cipher.deriveKey(
    password,
    new Uint8Array(Buffer.from(salt, "base64"))
  );
  const testDecrypted = await decrypt(
    testEncrypted.ciphertext,
    testEncrypted.iv,
    testKey
  ).catch((err) => {
    console.log("Error decrypting", err);
  });

  return testDecrypted === "test";
}

/** The password can't be changed while the server doesn't have every edit. */
export class UnsyncedEntriesError extends Error {
  name = "UnsyncedEntriesError";

  constructor() {
    super("Some entries aren't synced");
  }
}

/** Every entry as the server has it now, except the deleted ones. */
async function fetchEntries() {
  const limit = 20;
  const entries = new Map<string, SyncEntry>();
  let after = 0;
  let isLast = false;
  while (!isLast) {
    const page = await rpc.sync.pull({ after, limit });
    page.entries.forEach((entry) => entries.set(entry.id, entry));
    after = page.checkpoint;
    isLast = page.entries.length < limit;
  }
  return [...entries.values()].filter(({ status }) => status !== "DELETED");
}

/**
 * Changes the password: re-encrypts every entry with a new key and sends them
 * all to the server. The new versions reach this device by syncing.
 *
 * @throws UnsyncedEntriesError if an edit on this device isn't synced yet.
 */
export async function changePassword(oldPassword: string, newPassword: string) {
  const oldPasswordIsCorrect = await testPassword(oldPassword);
  if (!oldPasswordIsCorrect) {
    throw new Error("Incorrect password");
  }

  const { countUnsynced, pauseSyncing, startAccount } = await loadAccount();
  // It may still be opening.
  await startAccount(getSessionUser()!.id);
  if (await countUnsynced()) throw new UnsyncedEntriesError();

  // Or it would find that the key is stale before the new one is in place.
  await pauseSyncing();
  try {
    await replacePassword(newPassword);
  } finally {
    // Also if it failed: the server may have saved it and the reply been lost.
    await setKey();
  }
}

async function replacePassword(newPassword: string) {
  const newSalt = window.crypto.getRandomValues(new Uint8Array(16));
  const newKey = await cipher.deriveKey(newPassword, newSalt);

  const reencrypted: { id: string; ciphertext: any; iv: any }[] = [];
  // From the server, because it takes the text of every entry as it's sent, and
  // this device may not have the latest.
  for (const { id, ciphertext, iv, salt } of await fetchEntries()) {
    if (!ciphertext || !iv) throw new Error(`Entry ${id} has no text`);
    const text = await decryptEntry({ ciphertext, iv, salt });
    const encrypted = await encrypt(text, newKey);
    reencrypted.push({
      id,
      ciphertext: Buffer.from(encrypted.ciphertext).toJSON(),
      iv: Buffer.from(encrypted.iv).toJSON(),
    });
  }

  // Before the server has the salt, so that another tab, or this one if the
  // reply is lost, finds the key for it.
  await addKey(Buffer.from(newSalt).toString("base64"), newKey);
  await rpc.user.updatePassword({
    salt: Buffer.from(newSalt).toJSON(),
    journals: reencrypted,
  });

  await saveKey(newKey, newSalt);
  await updateSession();
}
