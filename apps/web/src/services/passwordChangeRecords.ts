// Keeps what is stored about password changes the same in every tab, and forgets
// the changes that no longer matter. passwordNotices() tells from them, and from
// the salt in the session, what to show.
import { getSessionUser, refreshSession } from "src/services/authClient";
import {
  currentSalt,
  isKeyStored,
  listChanges,
  type PasswordChange,
  removeChange,
  updateChange,
} from "src/services/keyring";
import { holdLock, isLockHeld } from "src/services/locks";
import { getServerSalt } from "src/services/serverSalt";
import { store } from "src/store";
import {
  type PasswordNotice,
  replacedSalts,
  setChanges,
} from "src/store/passwordChange";

let channel: BroadcastChannel | null = null;
let latestLoad = 0;
let onNewKey = () => {};

const logError = (error: unknown) =>
  console.error("Unable to follow password changes", (error as Error)?.name);

/** Has the other tabs look at what is stored, and ask for the salt again. */
function getChannel() {
  if (channel) return channel;
  channel = new BroadcastChannel("password-changes");
  channel.onmessage = () => {
    if (getSessionUser()) followOtherTab().catch(logError);
  };
  return channel;
}

/**
 * Has every other tab check whether its key is still the server's. Only one tab
 * syncs, and so is told by the server that it isn't.
 */
export function tellOtherTabs() {
  getChannel().postMessage(null);
}

async function followOtherTab() {
  await refreshServerSalt();
  const serverSalt = getServerSalt();
  const salt = currentSalt();
  if (!serverSalt || serverSalt === salt) return;
  // A tab without a current key already asks for the password.
  if (salt || (await isKeyStored(serverSalt))) onNewKey();
}

async function load() {
  const call = ++latestLoad;
  const userId = getSessionUser()?.id;
  const changes = userId ? await listChanges(userId) : [];
  if (call === latestLoad) store.dispatch(setChanges(changes));
  return changes;
}

/**
 * The server carries out a change only while it has the salt that the change is
 * based on, and it never gets an earlier one back, because salts are random.
 */
const isOver = ({ from, salt }: PasswordChange, serverSalt: string | null) =>
  serverSalt !== from && serverSalt !== salt;

/**
 * Reloads the session, and with it the server's salt. Changes that the server
 * can't carry out any more are forgotten. Their keys stay until tidyKeys()
 * finds that nothing uses them.
 *
 * @returns What refreshSession() returns. Only the session says whose salt it
 *   is, so check getSessionUser() before using it.
 */
export async function refreshServerSalt() {
  const userId = getSessionUser()?.id;
  const saltBefore = getServerSalt();
  // Before the salt is read: one that is added later can be based on a newer
  // salt than that.
  const changes = userId ? await listChanges(userId) : [];
  const isFresh = await refreshSession();
  if (isFresh && userId && getSessionUser()?.id === userId) {
    const serverSalt = getServerSalt();
    for (const change of changes) {
      if (isOver(change, serverSalt)) await removeChange(change.salt);
    }
    if (serverSalt !== saltBefore) tellOtherTabs();
  }
  await load();
  return isFresh;
}

interface PasswordChangeEvents {
  /**
   * The current key isn't the server's any more, or another tab has stored the
   * key that this one asks the password for.
   */
  onNewKey(): void;
}

/** Shows the user's changes in this tab, and follows the other tabs. */
export async function openPasswordChanges(events: PasswordChangeEvents) {
  ({ onNewKey } = events);
  getChannel();
  const changes = await load();
  const serverSalt = getServerSalt();
  // Either they are over, or the session here is older than they are.
  if (changes.some((change) => isOver(change, serverSalt))) {
    await refreshServerSalt();
  }
}

/** Runs what writes changes, and then shows the result in every tab. */
export async function writeChanges(write: () => Promise<void>) {
  await write();
  await load();
  tellOtherTabs();
}

const RUNNING_LOCK = "password-change";
let isRunningHere = false;

/**
 * Notes that a password change is under way, for passwordChangeState() in every
 * tab.
 *
 * @returns A function to call when it's over.
 */
export function noteRunning() {
  isRunningHere = true;
  const release = holdLock(RUNNING_LOCK);
  return () => {
    isRunningHere = false;
    release();
  };
}

/**
 * What a logout has to know, because it removes what is stored about password
 * changes: whether one is `running` in any tab, or it's `unknown` if one that
 * was sent will still be carried out. A browser without locks can't tell about
 * one that is running in another tab before that has stored it.
 */
export async function passwordChangeState() {
  if (isRunningHere || (await isLockHeld(RUNNING_LOCK))) return "running";
  const userId = getSessionUser()?.id;
  const changes = userId ? await listChanges(userId) : [];
  const serverSalt = getServerSalt();
  const replaced = replacedSalts(changes);
  const mayStillHappen = changes.some(
    ({ from, refusal }) =>
      !refusal && from === serverSalt && !replaced.has(from)
  );
  return mayStillHappen ? "unknown" : "none";
}

/** Removes a notice from every tab. */
export function dismissNotice({ status, changes }: PasswordNotice) {
  return writeChanges(async () => {
    for (const { salt } of changes) {
      if (status === "unchanged") await removeChange(salt);
      else await updateChange(salt, { dismissed: status });
    }
  });
}
