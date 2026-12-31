import { ORPCError } from "@orpc/client";
import { store } from "src/store";
import { closeLogoutWarning, setWaitingForOtherTab } from "src/store/logout";
import { setModal } from "src/store/modal";
import {
  NetworkStatus,
  setNetworkStatus,
  setWaitingForServer,
} from "src/store/network";
import * as cipher from "src/services/cipher";
import { canDecrypt, createKeyCheck } from "src/services/keyCheck";
import {
  adoptKeyFor,
  forgetKeys,
  getCurrentKey,
  getKeysOwner,
  getStoredSalt,
  isKeyStored,
  loadKeys,
  saveKey,
  unsetCurrentKey,
} from "src/services/keyring";
import {
  isLastTextLeft,
  OtherAccountTextError,
  TabBusyError,
  takeOverKeys,
} from "src/services/keysOwner";
import {
  openPasswordChanges,
  refreshServerSalt,
  tellOtherTabs,
} from "src/services/passwordChangeRecords";
import { closeRpc, rpc, resetRpc } from "src/services/rpc";
import { getServerSalt } from "src/services/serverSalt";
import { waitOrOnline } from "src/utils/waitOrOnline";
import { clearJournals } from "src/services/journal";
import { setOpenFailed } from "src/services/sync/ready";
import { waitForSaves } from "src/services/unsaved";
import { getAccountUser, getSessionUser } from "src/services/authClient";
import type { SessionUser } from "src/types";

// It brings RxDB along, which a visitor who isn't signed in doesn't need.
const loadAccount = () => import("src/services/sync/account");

export function isKeySet() {
  return !!getCurrentKey();
}

/** How long to wait before looking again whether another tab has saved. */
const OTHER_TAB_TIME = 2000;

let latestSetKey = 0;
/** The user that setKey() was last called for. */
let lastUserId: string | null = null;
/** The closing of an account, which has to end before one is opened. */
let closing: Promise<unknown> = Promise.resolve();
/** The connection is closed, because the session is another account's. */
let isDisconnected = false;
/** The dialog that asks for the password is open. */
let isAskingForPassword = false;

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
    const refreshed = await refreshServerSalt();
    if (isOvertaken() || !getSessionUser()) return false;
    if (refreshed) return true;
    store.dispatch(setWaitingForServer(true));
    await waitOrOnline(delay);
    if (isOvertaken() || !getSessionUser()) return false;
  }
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
  store.dispatch(closeLogoutWarning());
  isAskingForPassword = false;
  store.dispatch(setWaitingForServer(false));
  store.dispatch(setWaitingForOtherTab(false));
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
 * If another account's keys are on this device, they are removed first.
 */
export function setKey() {
  return openWithKey({ isStale: false });
}

/**
 * Does the same as setKey() when the current key turns out not to be the
 * server's, whatever the session here says: the password was changed in another
 * tab or on another device. The password is only asked for if no tab has stored
 * the new key.
 */
export function unlockAgain() {
  return openWithKey({ isStale: true });
}

/**
 * Closes the dialog that asks for the password, which only a signed-in user can
 * answer, so that one whose session has expired can sign in again. setKey()
 * then opens it again.
 */
export function hidePasswordPrompt() {
  if (isAskingForPassword) store.dispatch(setModal({ isVisible: false }));
  isAskingForPassword = false;
}

async function openWithKey({ isStale }: { isStale: boolean }) {
  if (!getSessionUser()) {
    throw new Error("No user session available");
  }
  if (isDisconnected) {
    isDisconnected = false;
    resetRpc().catch(() => {});
  }
  await openUntilDone({
    open: (isOvertaken) => findKey({ isStale, isOvertaken }),
    isWanted: () => !!getSessionUser(),
  });
}

/**
 * Keeps the entries open for text that isn't stored yet, though another account
 * has signed in. Until setKey() is called, saving goes on with the last
 * account's key, but nothing is synced, and nothing uses the other's session.
 */
export async function keepForUnsavedText() {
  hidePasswordPrompt();
  store.dispatch(closeLogoutWarning());
  store.dispatch(setWaitingForServer(false));
  store.dispatch(setWaitingForOtherTab(false));
  // It would connect again by itself, as the other account.
  isDisconnected = true;
  closeRpc();
  await openUntilDone({ open: openToSave, isWanted: () => isDisconnected });
}

async function openToSave(isOvertaken: () => boolean) {
  const { openWithoutSyncing, pauseSyncing } = await loadAccount();
  await pauseSyncing();
  await closing;
  if (isOvertaken()) return;
  const userId = getAccountUser()!.id;
  lastUserId = userId;
  // findKey() may have been looking for a newer one. This one still encrypts
  // the text, and the password for it opens it again.
  if (!isKeySet() && (await getKeysOwner()) === userId) {
    await loadKeys();
    const salt = await getStoredSalt();
    if (salt) await adoptKeyFor(salt, { isOvertaken });
  }
  if (!isOvertaken()) await openWithoutSyncing(userId);
}

interface OpenOptions {
  /** Opens the entries. It stops early once something newer does that. */
  open(isOvertaken: () => boolean): Promise<void>;
  /** Whether to try again after a failure. */
  isWanted(): boolean;
}

/** Tries to open the entries, and goes on in the background if that fails. */
async function openUntilDone({ open, isWanted }: OpenOptions) {
  const call = ++latestSetKey;
  const isOvertaken = () => call !== latestSetKey;
  let isWaitingForOtherTab = false;

  async function attempt() {
    try {
      await open(isOvertaken);
      return true;
    } catch (error) {
      if (isOvertaken()) return true;
      // While a tab is busy, nothing is known about the text any more.
      if (!(error instanceof TabBusyError)) {
        isWaitingForOtherTab = error instanceof OtherAccountTextError;
      }
      store.dispatch(setWaitingForOtherTab(isWaitingForOtherTab));
      console.error("Unable to open the entries", (error as Error)?.name);
      setOpenFailed(error as Error);
      store.dispatch(setNetworkStatus(NetworkStatus.failed));
      return false;
    }
  }

  async function keepTrying() {
    for (let delay = 1000; ; delay = Math.min(delay * 2, 30_000)) {
      await waitOrOnline(isWaitingForOtherTab ? OTHER_TAB_TIME : delay);
      if (isOvertaken() || !isWanted()) return;
      if (isWaitingForOtherTab && (await isTextStillLeft())) continue;
      if (isOvertaken() || !isWanted()) return;
      if (await attempt()) return;
    }
  }

  if (!(await attempt())) void keepTrying();
}

/** Whether trying again would only disturb the other tabs. */
async function isTextStillLeft() {
  const userId = getSessionUser()?.id;
  return !!userId && (await isLastTextLeft(userId).catch(() => false));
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
  // Another account's aren't even read.
  if ((await getKeysOwner()) === getSessionUser()!.id) await loadKeys();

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
    serverSalt = getServerSalt();
    // The server refuses some calls on a connection from before the change, such
    // as the one that checks a new password. Calls wait for the new connection
    // by themselves.
    if (isStale) {
      resetRpc().catch(() => {});
      // Also if the session here already had the new salt.
      tellOtherTabs();
    }
  }
  if (isOvertaken()) return;
  // A call that this one has overtaken may have been waiting.
  store.dispatch(setWaitingForServer(false));

  // By now the server has said who is signed in, or the stored salt is theirs.
  await takeOverKeys({ userId: getSessionUser()!.id, serverSalt });
  if (isOvertaken()) return;
  store.dispatch(setWaitingForOtherTab(false));
  await loadKeys();

  // Only a key whose salt the server has may encrypt: with another, nothing
  // could decrypt the entries after a logout. Earlier keys are kept, to decrypt
  // with.
  if (serverSalt) await adoptKeyFor(serverSalt, { isOvertaken });
  openPasswordChanges({
    onNewKey() {
      // The server refuses some calls on a connection from before the change.
      resetRpc().catch(() => {});
      setKey().catch((error) =>
        console.error("Unable to look for the key", error?.name)
      );
    },
  }).catch((error) =>
    console.error("Unable to follow password changes", error?.name)
  );
  if (isOvertaken()) return;

  if (isKeySet()) {
    hidePasswordPrompt();
    store.dispatch(setNetworkStatus(NetworkStatus.pending));
    const { startAccount } = await loadAccount();
    if (isOvertaken()) return;
    await startAccount(getSessionUser()!.id);
  } else {
    store.dispatch(
      setModal({ name: "PasswordInput", isVisible: true, keepOpen: true })
    );
    isAskingForPassword = true;
    if (serverSalt) lookForKeyOnFocus({ salt: serverSalt, isOvertaken });
  }
}

/**
 * While the password is asked for, looks for the key each time that the user
 * comes to this tab, because they may have entered the password in another one.
 */
function lookForKeyOnFocus({
  salt,
  isOvertaken,
}: {
  salt: string;
  isOvertaken: () => boolean;
}) {
  async function look() {
    if (!isOvertaken() && !(await isKeyStored(salt))) return;
    window.removeEventListener("focus", look);
    if (!isOvertaken()) await setKey();
  }
  window.addEventListener("focus", look);
}

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

/** Text encrypted with some key, in base64. */
type Encrypted = { ciphertext: string; iv: string };

/** `unknown` means that the account has nothing to check a password with. */
type Verdict = "right" | "wrong" | "unknown";

/**
 * Whether a password's key opens the account.
 *
 * @throws If that can't be told, which doesn't mean that the password is wrong.
 */
async function checkKey(key: CryptoKey, salt: string): Promise<Verdict> {
  // Always from the server, with the salt that it's for, because the session
  // can be older than a password change.
  const current = await rpc.sync.getKeyCheck();
  if (current.salt !== salt) throw new Error("The salt has changed");
  const { keyCheck } = current;
  if (keyCheck && (await canDecrypt(key, keyCheck))) return "right";

  // The key can still have written some of the entries. Before there were key
  // checks, an account without entries accepted any password, so a device can
  // have got a mistyped one, and what it wrote can only be read with that. With
  // a check, no new password gets in this way.
  const found = await tryEntries(key, salt);
  // An account from before there were checks only gets one from a device that
  // can read every entry (`addMissingKeyCheck`), so this can't be removed.
  if (found === "no entries") return keyCheck ? "wrong" : "unknown";
  return found === "decrypted" ? "right" : "wrong";
}

/**
 * Does the same as checkKey(), also on a connection that the server refuses to
 * send entries on, because it's from before the user had this salt.
 */
async function checkKeyOnAnyConnection(key: CryptoKey, salt: string) {
  try {
    return await checkKey(key, salt);
  } catch (error) {
    if (!(error instanceof ORPCError && error.code === "UNAUTHORIZED")) {
      throw error;
    }
    await resetRpc();
    // All of it, because the new connection can be another account's.
    return checkKey(key, salt);
  }
}

/**
 * Tries a key on the user's most recent entries, on the server and on this
 * device, which may have some that never synced. One that it decrypts is enough,
 * because another can be damaged, or have another key.
 */
async function tryEntries(key: CryptoKey, salt: string) {
  const decryptsAny = async (samples: Encrypted[]) => {
    for (const sample of samples) {
      if (await canDecrypt(key, sample)) return true;
    }
    return false;
  };
  const onServer = (await rpc.journal.getTestJournals()).flatMap(
    ({ ciphertext, iv }) =>
      ciphertext && iv
        ? [{ ciphertext: textOf(ciphertext), iv: textOf(iv) }]
        : []
  );
  if (await decryptsAny(onServer)) return "decrypted";
  const { findSamples } = await loadAccount();
  const here = await findSamples(salt);
  if (await decryptsAny(here)) return "decrypted";
  return onServer.length || here.length ? "not decrypted" : "no entries";
}

/** Bytes from the server, in base64. */
const textOf = ({ data }: { data: number[] }) => toBase64(new Uint8Array(data));

type NewKey = { key: CryptoKey; salt: Uint8Array };

interface ExistingPassword {
  password: string;
  salt: NonNullable<SessionUser["salt"]>;
  confirmedSalt?: string;
}

/**
 * Derives the key for the password of an account that has one.
 *
 * @returns Null if there is nothing to check the password with, and it wasn't
 *   confirmed.
 * @throws "Decryption failed" if it's the wrong password.
 */
async function deriveRightKey({
  password,
  salt,
  confirmedSalt,
}: ExistingPassword): Promise<NewKey | null> {
  const saltBytes = new Uint8Array(salt.data);
  const saltText = toBase64(saltBytes);
  const key = await cipher.deriveKey(password, saltBytes);
  let verdict = await checkKeyOnAnyConnection(key, saltText);
  if (verdict === "unknown") {
    if (confirmedSalt !== saltText) return null;
    // At once, so that no other password is accepted from here on. Another
    // device's can be stored already, and then that one decides.
    const { keyCheck } = await rpc.sync.addKeyCheck({
      salt: saltText,
      keyCheck: await createKeyCheck(key),
    });
    const isOurs = !!keyCheck && (await canDecrypt(key, keyCheck));
    verdict = isOurs ? "right" : "wrong";
  }
  if (verdict === "wrong") throw new Error("Decryption failed");
  return { key, salt: saltBytes };
}

/** Makes a salt for a new account, and saves it with the check of its key. */
async function createFirstKey(password: string): Promise<NewKey> {
  const salt = window.crypto.getRandomValues(new Uint8Array(16));
  const key = await cipher.deriveKey(password, salt);
  await rpc.user.setSalt({
    salt: Buffer.from(salt).toJSON(),
    keyCheck: await createKeyCheck(key),
  });
  return { key, salt };
}

interface CreateKeyOptions {
  /** What this returned before the user entered the same password again. */
  confirmedSalt?: string;
}

/**
 * Makes the password's key the current one and opens the entries. A new account
 * gets this password, unless another device has created one meanwhile.
 *
 * @returns Null once that is done. If the account has a password, but nothing to
 *   check this one with, nothing is stored, and this returns the account's salt
 *   in base64. The user then has to enter the password again, because every
 *   other one is refused from then on.
 * @throws "Decryption failed" if the account has another password. After any
 *   other error, it isn't known whether the password is right.
 */
export async function createKey(
  password: string,
  { confirmedSalt }: CreateKeyOptions = {}
): Promise<string | null> {
  const user = getSessionUser();
  if (!user) {
    throw new Error("No user session available");
  }

  let accountSalt = user.salt;
  let newKey: NewKey | null = null;
  if (!accountSalt) {
    try {
      newKey = await createFirstKey(password);
    } catch (error) {
      // Another device may have been first, or only the answer was lost. Then
      // the account has a salt, and this password has to be the one for it.
      await refreshServerSalt();
      const current = getSessionUser();
      if (current?.id !== user.id || !current.salt) throw error;
      accountSalt = current.salt;
    }
  }
  if (accountSalt) {
    newKey = await deriveRightKey({
      password,
      salt: accountSalt,
      confirmedSalt,
    });
    if (!newKey) return toBase64(new Uint8Array(accountSalt.data));
  }
  const { key, salt } = newKey!;

  // Persist key and salt to IndexedDB. The server has the salt by now, so if
  // this is interrupted, the same password is asked for again.
  await saveKey(key, salt);

  await updateSession();

  store.dispatch(setModal({ name: "PasswordInput", isVisible: false }));
  isAskingForPassword = false;
  await setKey();
  // Or they would go on asking for the password.
  tellOtherTabs();
  return null;
}

async function updateSession() {
  // Nothing may be encrypted with the old key while reconnecting
  unsetCurrentKey();
  // Update session
  await refreshServerSalt();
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
