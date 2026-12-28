import { store } from "src/store";
import { setModal } from "src/store/modal";
import * as cipher from "src/services/cipher";
import {
  adoptKeyFor,
  forgetKeys,
  getCurrentKey,
  getStoredSalt,
  loadKeys,
  saveKey,
  unsetCurrentKey,
} from "src/services/keyring";
import { clearCache, sync } from "src/services/journal";
import { rpc, resetRpc } from "src/services/rpc";
import { toArrayBuffer } from "src/utils/buffer";
import { queryClient } from "src/pages/_app";
import { getSessionUser, refreshSession } from "src/services/authClient";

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

/**
 * Refreshes the session until that succeeds, waiting longer after each failure.
 *
 * @returns False if the user signs out first, or a newer call of setKey takes
 *   over.
 */
async function waitForFreshSession(isOvertaken: () => boolean) {
  for (let delay = 1000; ; delay = Math.min(delay * 2, 30_000)) {
    const refreshed = await refreshSession();
    if (isOvertaken() || !getSessionUser()) return false;
    if (refreshed) return true;
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (isOvertaken() || !getSessionUser()) return false;
  }
}

export async function setKey() {
  if (!getSessionUser()) {
    throw new Error("No user session available");
  }

  const call = ++latestSetKey;
  const isOvertaken = () => call !== latestSetKey;
  // Nothing may be encrypted while it isn't known which key to use
  unsetCurrentKey();
  await loadKeys();

  let storedSalt = await getStoredSalt();
  let serverSalt = getServerSalt();
  if (serverSalt !== storedSalt) {
    // The session may be older than a password change that was stored here, so
    // nothing is decided until it has been reloaded.
    if (!(await waitForFreshSession(isOvertaken))) return;
    serverSalt = getServerSalt();
    storedSalt = await getStoredSalt();
  }

  if (isOvertaken()) return;

  // The password was changed elsewhere, or another account has signed in, so
  // the cached entries may be out of date or someone else's. With no salt on
  // either side, a logout that raced with a sync may have left some behind.
  if (!serverSalt || serverSalt !== storedSalt) await clearCache();
  if (isOvertaken()) return;

  // Only a key whose salt the server has may encrypt: with another, nothing
  // could decrypt the entries after a logout. Earlier keys are kept, to decrypt
  // with.
  if (serverSalt) await adoptKeyFor(serverSalt);
  if (isOvertaken()) return;

  if (isKeySet()) {
    queryClient.fetchQuery({ queryKey: "journal" });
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

export async function changePassword(oldPassword: string, newPassword: string) {
  const oldPasswordIsCorrect = await testPassword(oldPassword);
  if (!oldPasswordIsCorrect) {
    throw new Error("Incorrect password");
  }

  // sync with server
  const { journalsById } = await sync({ reset: true });
  const updatedJournals: any = [];

  // create new key from new password
  const newSalt = window.crypto.getRandomValues(new Uint8Array(16));
  const newKey = await cipher.deriveKey(newPassword, newSalt);

  // decrypt then re-encrypt journals
  for (const id in journalsById) {
    const journal = journalsById[id];
    if (journal.status === "DELETED") continue;
    const decrypted = await decrypt(
      journal.ciphertext as ArrayBuffer,
      journal.iv as Uint8Array
    );
    const { ciphertext, iv } = await encrypt(decrypted, newKey);
    (journal as any).ciphertext = ciphertext;
    (journal as any).iv = iv;
    updatedJournals.push({
      id: journal.id,
      ciphertext: Buffer.from(ciphertext).toJSON(),
      iv: Buffer.from(iv).toJSON(),
    });
  }

  await rpc.user.updatePassword({
    salt: Buffer.from(newSalt).toJSON(),
    journals: updatedJournals,
  });

  // Update local crypto store
  const storedSalt = await saveKey(newKey, newSalt);

  // Update session
  await updateSession();

  // updateSession left no key current
  await adoptKeyFor(storedSalt);

  // Sync with server
  await sync({ reset: true });
}
