import {
  askForSession,
  authClient,
  getAccountUser,
  getOtherUser,
  getSessionUser,
  refreshSession,
} from "src/services/authClient";
import { closeJournal } from "src/services/crypto";
import { getKeysOwner, removeAllKeys } from "src/services/keyring";
import { journalStore } from "src/services/localForage";
import {
  forgetSignOut,
  isLoggedOut,
  loggedOutUserId,
  needsCleanup,
  noteCleanedUp,
  noteLogout,
  noteSignOut,
  pendingSignOut,
} from "src/services/logoutMarker";
import {
  askAboutSignOut,
  closeOtherTabs,
  hasTextElsewhere,
  leavePage,
  noteSessionFound,
  runLogout,
  saveInOtherTabs,
  settleSignOut,
} from "src/services/logoutTabs";
import { passwordChangeState } from "src/services/passwordChangeRecords";
import { onConnectionChange } from "src/services/rpc";
import { saveTyped } from "src/services/unsaved";
import { store } from "src/store";
import {
  askToDiscard,
  hidePages,
  type LogoutFailure,
  logoutFailed,
  startLogout,
  stopLogout,
  type Unsynced,
  warnBeforeLogout,
} from "src/store/logout";

// They bring RxDB along, which a visitor who isn't signed in doesn't need.
const loadAccount = () => import("src/services/sync/account");
const loadDatabase = () => import("src/services/sync/database");

/** How long a logout waits for edits that are on their way to the server. */
const SYNC_TIME = 3000;
const SIGN_OUT_TIME = 8000;
const SESSION_TIME = 5000;
/** Longer than takeOverKeys() takes in another tab, or in this one. */
const START_TIME = 10_000;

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
async function removeKeys(userId: string | undefined) {
  try {
    await closeJournal();
  } finally {
    // Whatever fails, because the keys are what makes the entries readable.
    await removeAllKeys({ userId });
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
  await removeKeys(user?.id);
  if (user && !keepEntries) await removeEntries(user.id);
}

interface LogoutOptions {
  /** The user was warned, and logs out though something isn't synced. */
  force?: boolean;
}

let running: Promise<void> | null = null;
/** What the user was last told would be lost, or forgotten. */
let told: Pick<Unsynced, "unsaved" | "isTabSilent" | "isPasswordUnknown"> = {
  unsaved: 0,
  isTabSilent: false,
  isPasswordUnknown: false,
};

/**
 * Logs the user out in every tab, and removes the keys and entries from this
 * device. If something isn't synced, it only opens the warning, and with
 * `force` it keeps the entries, encrypted, until the user signs in again.
 *
 * Only the server can end the session. If it doesn't confirm that, nothing is
 * removed and the user is told so, until it's known whether it has.
 */
export function logout({ force = false }: LogoutOptions = {}): Promise<void> {
  running ??= startWhenPossible(force).finally(() => (running = null));
  return running;
}

async function startWhenPossible(force: boolean) {
  if (getOtherUser()) {
    // This tab's account isn't signed in any more, and the session that would
    // end is another one's. All that is left here is the text.
    store.dispatch(askToDiscard(true));
    return;
  }
  // Already now, because it can take a while. The tab can notice meanwhile that
  // another account has signed in, whose session mustn't be ended.
  const userId = getAccountUser()?.id;
  store.dispatch(startLogout());
  try {
    const hasRun = await runLogout(() => tryLogout({ userId, force }), {
      timeout: START_TIME,
    });
    if (!hasRun) store.dispatch(logoutFailed("busy"));
  } catch (error) {
    // Nothing was removed, but it isn't known here whether the server was asked.
    console.error("Unable to log out", (error as Error)?.name);
    store.dispatch(logoutFailed("server"));
  }
}

interface LogoutAttempt {
  /** Who clicked. */
  userId: string | undefined;
  force: boolean;
}

async function tryLogout({ userId, force }: LogoutAttempt) {
  if (!navigator.onLine) {
    store.dispatch(logoutFailed("offline"));
    return;
  }
  let canReadKeys = true;
  // Whatever is wrong with the storage, the user has to be able to log out.
  const passwordChange = await passwordChangeState().catch((error) => {
    console.error("Unable to read the password changes", error?.name);
    canReadKeys = false;
    return "unknown" as const;
  });
  if (passwordChange === "running") {
    store.dispatch(logoutFailed("passwordChange"));
    return;
  }

  const { otherTabs, ...found } = await findUnsynced({ waitForSync: !force });
  const unsynced = {
    ...found,
    isCertain: found.isCertain && canReadKeys,
    isPasswordUnknown: passwordChange === "unknown",
  };
  if (hasToWarn({ unsynced, force })) {
    told = unsynced;
    store.dispatch(warnBeforeLogout(unsynced));
    return;
  }

  const outcome = await endSession(userId);
  // runLogout() closes this tab then, as it does the others. The next page
  // removes the keys, which may be those of someone who has signed in since.
  if (outcome === "settled") return;
  if (outcome === "otherAccount") return followOtherAccount();
  if (outcome !== "loggedOut") {
    store.dispatch(logoutFailed(outcome));
    return;
  }
  noteLogout();
  store.dispatch(hidePages());
  try {
    await clearDevice({ userId, otherTabs });
  } catch (error) {
    // The next page removes the keys, if that is what failed.
    console.error("Unable to clear the local data", (error as Error)?.name);
  }
  leavePage();
}

/**
 * Has this tab find out that another account has signed in. It then changes over
 * to that one, or asks about text that isn't stored (`replaced`).
 */
async function followOtherAccount() {
  if (!(await refreshSession({ timeout: SESSION_TIME }))) {
    store.dispatch(logoutFailed("notAsked"));
    return;
  }
  store.dispatch(stopLogout());
  if (getOtherUser()) store.dispatch(askToDiscard(true));
}

function hasToWarn({
  unsynced,
  force,
}: {
  unsynced: Unsynced;
  force: boolean;
}) {
  const { edits, setAside, unsaved, isCertain } = unsynced;
  const { isTabSilent, isPasswordUnknown } = unsynced;
  if (force) {
    // Only if there is more to lose than the user agreed to.
    return (
      unsaved > told.unsaved ||
      (isTabSilent && !told.isTabSilent) ||
      (isPasswordUnknown && !told.isPasswordUnknown)
    );
  }
  return edits + setAside > 0 || !isCertain || isPasswordUnknown;
}

/**
 * Stores what is typed in every tab, waits a short time for the sync, and
 * counts what is left.
 */
async function findUnsynced({
  waitForSync,
}: {
  waitForSync: boolean;
}): Promise<
  Omit<Unsynced, "isPasswordUnknown"> & { otherTabs: string[] }
> {
  let isOwnerKnown = true;
  const keysOwner = getKeysOwner().catch((error) => {
    console.error("Unable to read whose the keys are", error?.name);
    isOwnerKnown = false;
    return null;
  });
  const [here, others] = await Promise.all([
    saveTyped(),
    // The last account's, if it still has text in a tab (keysOwner.ts).
    keysOwner.then((userId) =>
      saveInOtherTabs(userId ?? getAccountUser()?.id)
    ),
  ]);
  const unsavedIds = [...new Set([...here, ...others.unsavedIds])];
  const found = {
    unsaved: unsavedIds.length,
    otherTabs: others.tabs,
    isCertain: others.isComplete && isOwnerKnown,
    isTabSilent: !others.isComplete,
  };
  try {
    if (waitForSync) await waitUntilSynced();
    const { countUnsynced } = await loadAccount();
    return { ...found, ...(await countUnsynced(unsavedIds)) };
  } catch (error) {
    console.error("Unable to count the entries", (error as Error)?.name);
    return {
      ...found,
      edits: unsavedIds.length,
      refused: 0,
      setAside: 0,
      setAsideBecause: { edited: 0, deleted: 0, locked: 0 },
      isCertain: false,
    };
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

/**
 * Asks the server to end the user's session, and finds out what became of it.
 *
 * @returns `loggedOut` if it has ended, and `settled` if another tab knew that
 *   before this one. `otherAccount` if the session is another account's, which
 *   is left as it is. Otherwise why it failed.
 */
async function endSession(
  userId: string | undefined
): Promise<"loggedOut" | "settled" | "otherAccount" | LogoutFailure> {
  let isRefused = false;
  try {
    // The one that the server will end. This tab may know an older one, or none
    // if it has expired and the user has signed in again in another tab.
    const session = await askForSession({ timeout: SESSION_TIME });
    if (session && userId && session.userId !== userId) return "otherAccount";
    if (session) noteSessionFound();
    // Before the server has done it, because this tab can be closed any time.
    noteSignOut({ sessionId: session?.id ?? null, userId: userId ?? null });
  } catch {
    // It hasn't been asked to end anything, unless an earlier try did.
    return pendingSignOut() ? "server" : "notAsked";
  }
  try {
    const { error } = await authClient.signOut({
      fetchOptions: { timeout: SIGN_OUT_TIME },
    });
    if (!error) return isLoggedOut() ? "settled" : "loggedOut";
    // After any other error, the server may still do it.
    isRefused = error.status >= 400 && error.status < 500;
  } catch {
    // Only the answer may have been lost.
  }
  const outcome = await askAboutSignOut();
  switch (outcome) {
    case "loggedOut":
    case "settled":
      return outcome;
    case "signedIn":
      if (isRefused) forgetSignOut();
      return pendingSignOut() ? "late" : "signedIn";
    case "replaced":
      // The next page would take it for a logout, and remove the keys.
      forgetSignOut();
      return "signedIn";
    case "unknown":
      return "server";
  }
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
  await removeStoredKeys(userId);

  const areClosed =
    closedHere.status === "fulfilled" &&
    closedOthers.status === "fulfilled" &&
    closedOthers.value;
  // Again, because of what was typed since. It stays until the next sign-in.
  if (!areClosed || !userId || (await hasTextElsewhere(userId))) return;
  if (!(await hasUnsyncedEntries())) {
    const { removeDatabase } = await loadDatabase();
    // It waits for ever if a frozen tab still has the database open. The
    // browser then removes it once that tab is gone.
    await Promise.race([removeDatabase(userId), sleep(SYNC_TIME)]);
  }
}

async function removeStoredKeys(userId: string | undefined | null) {
  await removeAllKeys({ userId });
  // The encrypted entries that the app kept before it had a database.
  await journalStore.clear();
  noteCleanedUp();
}

/**
 * Finishes a logout that was interrupted, such as because the tab was closed:
 * finds out whether the session has ended, and then removes the keys. Call it
 * before any key is used. The entries stay, encrypted.
 */
export async function finishLogout() {
  const wasPending = !!pendingSignOut();
  if (wasPending) await settleSignOut();
  if (!needsCleanup()) return;
  try {
    // Removing them also forgets that user's password changes, but not those
    // that another account still has to be told of.
    await removeStoredKeys(loggedOutUserId() ?? (await getKeysOwner()));
  } catch (error) {
    // The next page tries again.
    console.error("Unable to remove the keys", (error as Error)?.name);
  }
  // It has loaded as if the user were still signed in.
  if (wasPending && getAccountUser() && !getSessionUser()) leavePage();
}
