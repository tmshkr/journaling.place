import {
  authClient,
  getAccountUser,
  getSessionUser,
  refreshSession,
} from "src/services/authClient";
import { closeJournal } from "src/services/crypto";
import { cryptoStore, journalStore } from "src/services/localForage";
import {
  needsCleanup,
  noteCleanedUp,
  noteLogout,
} from "src/services/logoutMarker";
import { closeOtherTabs, saveInOtherTabs } from "src/services/logoutTabs";
import { onConnectionChange } from "src/services/rpc";
import { forgetUnsaved, saveTyped } from "src/services/unsaved";
import { store } from "src/store";
import {
  hidePages,
  logoutFailed,
  startLogout,
  type Unsynced,
  warnBeforeLogout,
} from "src/store/logout";
import { setModal } from "src/store/modal";

// They bring RxDB along, which a visitor who isn't signed in doesn't need.
const loadAccount = () => import("src/services/sync/account");
const loadDatabase = () => import("src/services/sync/database");

/** How long a logout waits for edits that are on their way to the server. */
const SYNC_TIME = 3000;
const SIGN_OUT_TIME = 10_000;

const sleep = (time: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, time));

/**
 * Whether this device has changes that the server doesn't, or versions of
 * entries that were set aside. If that can't be told, such as because the
 * entries can't be opened, it says that it has.
 */
export async function hasUnsyncedEntries() {
  try {
    const { countUnsynced } = await loadAccount();
    const { edits, setAside } = await countUnsynced();
    return edits + setAside > 0;
  } catch {
    return true;
  }
}

/** Closes the entries in this tab, and removes every key from this device. */
async function removeKeys() {
  try {
    await closeJournal();
  } finally {
    // Whatever fails, because the keys are what makes the entries readable.
    await cryptoStore.clear();
  }
}

async function removeEntries(userId: string) {
  await journalStore.clear();
  const { removeDatabase } = await loadDatabase();
  await removeDatabase(userId);
}

interface ClearOptions {
  /** Removes only the keys. An entry that isn't synced is nowhere else. */
  keepEntries?: boolean;
}

/** Removes the account's keys and entries from this device. */
export async function clearLocalData({
  keepEntries = false,
}: ClearOptions = {}) {
  const user = getAccountUser();
  await removeKeys();
  if (user && !keepEntries) await removeEntries(user.id);
}

interface LogoutOptions {
  /** The user was warned, and logs out though something isn't synced. */
  force?: boolean;
}

let running: Promise<void> | null = null;
/** How many entries' text the user was told would be lost. */
let toldLost = 0;

/**
 * Logs the user out in every tab, and removes the keys and entries from this
 * device. If something isn't synced, it only opens the warning, and with
 * `force` it keeps the entries, encrypted, until the user signs in again.
 *
 * Only the server can end the session. If it can't be reached, the user stays
 * logged in, and is told so.
 */
export function logout({ force = false }: LogoutOptions = {}): Promise<void> {
  running ??= tryLogout(force).finally(() => (running = null));
  return running;
}

async function tryLogout(force: boolean) {
  store.dispatch(startLogout());
  if (!navigator.onLine) {
    store.dispatch(logoutFailed("offline"));
    return;
  }

  const { otherTabs, ...unsynced } = await findUnsynced({ waitForSync: !force });
  const { edits, setAside, unsaved, isCertain } = unsynced;
  const isAllSynced = edits + setAside === 0 && isCertain;
  if (!isAllSynced && !(force && unsaved <= toldLost)) {
    toldLost = unsaved;
    store.dispatch(warnBeforeLogout(unsynced));
    store.dispatch(
      setModal({ name: "LogoutWarning", isVisible: true, keepOpen: false })
    );
    return;
  }

  const user = getAccountUser();
  if (!(await endSession())) {
    store.dispatch(logoutFailed("server"));
    return;
  }
  noteLogout();
  store.dispatch(hidePages());
  try {
    await clearDevice({ userId: user?.id, otherTabs });
  } catch (error) {
    // The next page removes the keys, if that is what failed.
    console.error("Unable to clear the local data", (error as Error)?.name);
  }
  // Or the browser would ask whether to leave the page.
  forgetUnsaved();
  // Reload, so nothing decrypted stays in memory.
  window.location.assign("/");
}

/**
 * Stores what is typed in every tab, waits a short time for the sync, and
 * counts what is left.
 */
async function findUnsynced({
  waitForSync,
}: {
  waitForSync: boolean;
}): Promise<Unsynced & { otherTabs: string[] }> {
  const [here, others] = await Promise.all([saveTyped(), saveInOtherTabs()]);
  const unsavedIds = [...new Set([...here, ...others.unsavedIds])];
  const found = {
    unsaved: unsavedIds.length,
    otherTabs: others.tabs,
    isCertain: others.isComplete,
  };
  try {
    if (waitForSync) await waitUntilSynced();
    const { countUnsynced } = await loadAccount();
    return { ...found, ...(await countUnsynced(unsavedIds)) };
  } catch (error) {
    console.error("Unable to count the entries", (error as Error)?.name);
    return { ...found, edits: unsavedIds.length, setAside: 0, isCertain: false };
  }
}

function isConnected() {
  let connected = false;
  onConnectionChange((now) => (connected = now))();
  return connected;
}

async function waitUntilSynced() {
  const { countPendingEdits } = await loadAccount();
  const endsAt = Date.now() + SYNC_TIME;
  while (isConnected() && Date.now() < endsAt) {
    // It fails while the account isn't open, and then nothing is synced.
    const { waiting } = await countPendingEdits().catch(() => ({ waiting: 0 }));
    if (!waiting) return;
    await sleep(100);
  }
}

/** Returns false if the user is still signed in, or that can't be told. */
async function endSession() {
  try {
    const { error } = await authClient.signOut({
      fetchOptions: { timeout: SIGN_OUT_TIME },
    });
    if (!error) return true;
  } catch {
    // Asked for below.
  }
  // Only the answer may have been lost.
  await refreshSession();
  return !getSessionUser();
}

async function clearDevice({
  userId,
  otherTabs,
}: {
  userId: string | undefined;
  otherTabs: string[];
}) {
  const [closedHere, closedOthers] = await Promise.allSettled([
    closeJournal(),
    closeOtherTabs(otherTabs),
  ]);
  // Only now, because the other tabs still encrypt what was typed at last.
  await removeStoredKeys();

  const areClosed =
    closedHere.status === "fulfilled" &&
    closedOthers.status === "fulfilled" &&
    closedOthers.value;
  // Again, because of what was typed since. It stays until the next sign-in.
  if (areClosed && userId && !(await hasUnsyncedEntries())) {
    const { removeDatabase } = await loadDatabase();
    // It waits for ever if a frozen tab still has the database open. The
    // browser then removes it once that tab is gone.
    await Promise.race([removeDatabase(userId), sleep(SYNC_TIME)]);
  }
}

async function removeStoredKeys() {
  await cryptoStore.clear();
  // The encrypted entries that the app kept before it had a database.
  await journalStore.clear();
  noteCleanedUp();
}

/**
 * Removes the keys if a logout couldn't, such as because the tab was closed.
 * Call it before any key is used.
 */
export async function finishLogout() {
  if (!needsCleanup()) return;
  // The next page tries again if it fails.
  await removeStoredKeys().catch((error) =>
    console.error("Unable to remove the keys", error?.name)
  );
}
