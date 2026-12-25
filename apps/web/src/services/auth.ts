import { authClient } from "src/services/authClient";
import { cryptoStore, journalStore } from "src/services/localForage";
import { clearKey } from "src/services/crypto";

export async function logout() {
  await cryptoStore.clear();
  await journalStore.clear();
  clearKey();
  await authClient.signOut();
  // Reload, so nothing decrypted stays in memory.
  window.location.assign("/");
}
