import { authClient, getSessionUser } from "src/services/authClient";
import { cryptoStore, journalStore } from "src/services/localForage";
import { clearKey } from "src/services/crypto";

/** Removes the account's keys and entries from this device. */
export async function clearLocalData() {
  const user = getSessionUser();
  const [{ stopAccount }, { removeDatabase }] = await Promise.all([
    import("src/services/sync/account"),
    import("src/services/sync/database"),
  ]);
  // First, so that nothing is written any more.
  await stopAccount();
  clearKey();
  await cryptoStore.clear();
  await journalStore.clear();
  if (user) await removeDatabase(user.id);
}

export async function logout() {
  // Even if that fails, so that the user isn't left signed in.
  await clearLocalData().catch((error) =>
    console.error("Unable to clear the local data", error?.name)
  );
  await authClient.signOut();
  // Reload, so nothing decrypted stays in memory.
  window.location.assign("/");
}
