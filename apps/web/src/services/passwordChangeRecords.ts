// Keeps what is stored about password changes the same in every tab, and forgets
// the changes that no longer matter. passwordNotices() tells from them, and from
// the salt in the session, what to show.
import { getSessionUser, refreshSession } from "src/services/authClient";
import {
  listChanges,
  type PasswordChange,
  removeChange,
  updateChange,
} from "src/services/keyring";
import { getServerSalt } from "src/services/serverSalt";
import { store } from "src/store";
import { type PasswordNotice, setChanges } from "src/store/passwordChange";

let channel: BroadcastChannel | null = null;
let latestLoad = 0;

const logError = (error: unknown) =>
  console.error("Unable to follow password changes", (error as Error)?.name);

/** Has the other tabs look at what is stored, and ask for the salt again. */
function getChannel() {
  if (channel) return channel;
  channel = new BroadcastChannel("password-changes");
  channel.onmessage = () => {
    if (getSessionUser()) refreshServerSalt().catch(logError);
  };
  return channel;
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
    if (serverSalt !== saltBefore) getChannel().postMessage(null);
  }
  await load();
  return isFresh;
}

/** Shows the user's changes in this tab, and follows the other tabs. */
export async function openPasswordChanges() {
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
  getChannel().postMessage(null);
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
