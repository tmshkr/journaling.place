// Finds out what became of the password changes that got no reply, and tells the
// user. Whichever tab hears of it first makes the new key current, so this goes
// by what the tabs have stored, and works after a reload and in any tab.
import { getSessionUser, refreshSession } from "src/services/authClient";
import {
  forgetPendingChange,
  getStoredSalt,
  listPendingChanges,
  type PendingChange,
  settlePendingChange,
} from "src/services/keyring";
import { getServerSalt } from "src/services/serverSalt";
import { store } from "src/store";
import {
  clearUnknownPasswordChange,
  type PasswordChange,
  setPasswordChange,
} from "src/store/passwordChange";
import { waitOrOnline } from "src/utils/waitOrOnline";

const POLL_TIME = 1000;
const RETRY_TIME = 30_000;
/**
 * How long after it was sent the server may still carry out a change. MongoDB's
 * driver starts a transaction again for up to 2 minutes, and the last one can
 * take another minute, so this is safely more.
 */
const MAX_DELAY = 5 * 60_000;

/** The salts of the changes that this tab is following. */
const followed = new Set<string>();

/**
 * Tells the user how each change ended, once that is known, and until then that
 * it isn't. The app shows it on every page.
 */
export function followPendingChanges(changes: PendingChange[]) {
  for (const change of changes) {
    const { salt } = change;
    if (followed.has(salt)) continue;
    followed.add(salt);
    follow(change)
      .catch((error) =>
        console.error("Unable to follow a password change", error?.name)
      )
      .finally(() => followed.delete(salt));
  }
}

const report = (change: PasswordChange) =>
  store.dispatch(setPasswordChange(change));

/**
 * Stops waiting for a change after a later one. This is safe because the server
 * carries out a change only while it has the salt that the change is based on,
 * and it never gets that one back: salts are random. The key stays until
 * tidyKeys() finds that nothing uses it, for the change may have been carried
 * out before the later one.
 */
async function forget(salt: string) {
  await forgetPendingChange(salt);
  store.dispatch(clearUnknownPasswordChange());
}

async function follow({ salt, from, userId }: PendingChange) {
  const isSignedIn = () => getSessionUser()?.id === userId;
  let isReported = false;
  while (isSignedIn()) {
    // In this order, because a tab that makes the key current stores the salt
    // before it removes the change.
    const change = await findPendingChange({ userId, salt });
    const storedSalt = await getStoredSalt();
    if (!isSignedIn()) return;

    if (storedSalt === salt) {
      if (change) await forgetPendingChange(salt);
      return report({ status: "changed" });
    }
    // A tab that asks for a later password hasn't stored its salt yet.
    const serverSalt = getServerSalt();
    const isPossible = serverSalt === from || serverSalt === salt;
    if (storedSalt !== from || !isPossible) return forget(salt);
    // The tab that asked for it was told that the server refused.
    if (!change) return report({ status: "unchanged" });
    if (change.isSettled) return;

    if (!isReported) report({ status: "unknown" });
    isReported = true;
    if (Date.now() < change.sentAt + MAX_DELAY) {
      await waitOrOnline(POLL_TIME);
    } else if (!(await refreshSession())) {
      await waitOrOnline(RETRY_TIME);
    } else if (getServerSalt() !== from) {
      // Syncing finds that out too, and looks for the key.
      await waitOrOnline(POLL_TIME);
    } else if (await isStillAsSent(change)) {
      if (!isSignedIn()) return;
      // It keeps the key, in case this is wrong after all.
      await settlePendingChange(change);
      return report({ status: "unchanged" });
    }
  }
}

async function findPendingChange({
  userId,
  salt,
}: Pick<PendingChange, "userId" | "salt">) {
  const changes = await listPendingChanges(userId);
  return changes.find((change) => change.salt === salt);
}

/** Another tab may have sent it again, or heard how it ended. */
async function isStillAsSent(change: PendingChange) {
  return (await findPendingChange(change))?.sentAt === change.sentAt;
}
