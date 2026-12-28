import { authClient, getSessionUser } from "src/services/authClient";
import { cryptoStore, journalStore } from "src/services/localForage";
import { clearKey } from "src/services/crypto";
import { forgetUnsaved } from "src/services/unsaved";

/**
 * Whether this device has changes that the server doesn't, or versions of
 * entries that were set aside. If that can't be
 * told, such as because the entries can't be opened, it says that it has.
 */
export async function hasUnsyncedEntries() {
  try {
    const { countUnsynced } = await import("src/services/sync/account");
    return (await countUnsynced()) > 0;
  } catch {
    return true;
  }
}

interface ClearOptions {
  /** Removes only the keys. An entry that isn't synced is nowhere else. */
  keepEntries?: boolean;
}

/** Removes the account's keys and entries from this device. */
export async function clearLocalData({
  keepEntries = false,
}: ClearOptions = {}) {
  const user = getSessionUser();
  try {
    const { stopAccount } = await import("src/services/sync/account");
    // First, so that nothing is written any more.
    await stopAccount();
  } finally {
    // Whatever fails, because the keys are what makes the entries readable.
    clearKey();
    await cryptoStore.clear();
  }
  if (keepEntries) return;
  await journalStore.clear();
  if (!user) return;
  const { removeDatabase } = await import("src/services/sync/database");
  await removeDatabase(user.id);
}

export async function logout() {
  // Even if that fails, so that the user isn't left signed in.
  await clearLocalData().catch((error) =>
    console.error("Unable to clear the local data", error?.name)
  );
  // Or the browser would ask whether to leave the page.
  forgetUnsaved();
  await authClient.signOut();
  // Reload, so nothing decrypted stays in memory.
  window.location.assign("/");
}
