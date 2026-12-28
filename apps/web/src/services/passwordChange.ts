// Changes the password. The server replaces the salt and every entry in one
// step, and only if this device has re-encrypted exactly what it has. This
// module only finds out whether that happened: unlockAgain() then makes the new
// key current, as it does in the other tabs, and syncing brings the new versions
// to this device.
import { ORPCError } from "@orpc/client";
import type { SyncEntry } from "common/sync/schemas.ts";
import { getSessionUser } from "src/services/authClient";
import * as cipher from "src/services/cipher";
import { setKey, testPassword, unlockAgain } from "src/services/crypto";
import {
  addPendingKey,
  currentSalt,
  decryptEntry,
  discardPendingKey,
} from "src/services/keyring";
import { onConnectionChange, rpc } from "src/services/rpc";
import { hasUnsaved } from "src/services/unsaved";
import { store } from "src/store";
import { setPasswordChangeUnknown } from "src/store/network";
import { waitOrOnline } from "src/utils/waitOrOnline";

// It brings RxDB along, which the settings page can do without until then.
const loadAccount = () => import("src/services/sync/account");

const SYNC_TIMEOUT = 30_000;
const POLL_TIME = 250;
const MAX_ATTEMPTS = 3;
const PULL_PAGE = 20;

/** The password wasn't changed. The message tells the user why. */
export class PasswordChangeError extends Error {
  name = "PasswordChangeError";
}

/** The server has another salt than the one that the change was based on. */
class OtherSaltError extends PasswordChangeError {
  constructor(public salt: string | null) {
    super(
      "Your password was already changed elsewhere, so it wasn't changed here."
    );
  }
}

/**
 * Changes the password: re-encrypts every entry with a new key and has the
 * server replace them all at once. An edit made meanwhile, here or elsewhere,
 * is kept. If the reply is lost, this waits until the server says whether it
 * happened, and the app shows that it isn't known.
 *
 * @throws PasswordChangeError, with a message for the user, if the password
 *   can't be changed now. Nothing was changed then.
 */
export async function changePassword(oldPassword: string, newPassword: string) {
  const salt = currentSalt();
  if (!salt || !(await testPassword(oldPassword))) {
    throw new Error("Incorrect password");
  }
  const userId = getSessionUser()!.id;
  const { countPendingEdits, pauseSyncing, startAccount } = await loadAccount();
  // It may still be opening.
  await startAccount(userId);
  await untilSynced(countPendingEdits);

  // Or it would find that the key is stale while this isn't done.
  await pauseSyncing();
  let isKeyStale = true;
  try {
    await replacePassword({ salt, newPassword, userId });
  } catch (error) {
    isKeyStale = error instanceof OtherSaltError;
    throw error;
  } finally {
    // Syncing goes on, whatever happened.
    if (getSessionUser()) await (isKeyStale ? unlockAgain() : setKey());
  }
}

/** Waits until the server has everything that was written on this device. */
async function untilSynced(
  countPendingEdits: () => Promise<{ waiting: number; refused: number }>
) {
  const deadline = Date.now() + SYNC_TIMEOUT;
  let isConnected = false;
  const stopListening = onConnectionChange((connected) => {
    isConnected = connected;
  });
  try {
    for (;;) {
      // First, because what is saved after this is among the edits.
      const isSaved = !hasUnsaved();
      const { waiting, refused } = await countPendingEdits();
      if (refused) {
        throw new PasswordChangeError(
          "One of your entries couldn't be synced. Shorten or delete it, and then change your password."
        );
      }
      if (isSaved && !waiting && isConnected) return;
      if (Date.now() >= deadline) {
        throw new PasswordChangeError(
          "Some entries haven't synced yet. Try again when you're connected."
        );
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_TIME));
    }
  } finally {
    stopListening();
  }
}

interface ReplaceOptions {
  /** The salt of the current key. */
  salt: string;
  newPassword: string;
  userId: string;
}

/** Returns once the server has the new salt, or throws if it hasn't. */
async function replacePassword({ salt, newPassword, userId }: ReplaceOptions) {
  const newSaltBytes = window.crypto.getRandomValues(new Uint8Array(16));
  const newSalt = toBase64(newSaltBytes);
  const newKey = await cipher.deriveKey(newPassword, newSaltBytes);
  // Before the server has the salt, so that every tab finds the key for it, also
  // after a reload.
  await addPendingKey(newSalt, newKey);

  // A request that got no answer could still be carried out later on.
  let mayStillHappen = false;
  try {
    for (let attempt = 1; ; attempt++) {
      const { entries, checkpoint } = await fetchEntries(salt);
      const reencrypted = await reencrypt(entries, newKey);
      try {
        await rpc.sync.changePassword({
          salt,
          newSalt,
          checkpoint,
          entries: reencrypted,
        });
        return;
      } catch (error) {
        const isOutOfDate = reasonOf(error) === "OUT_OF_DATE";
        if (!isOutOfDate) {
          if (isRefusal(error)) throw error;
          mayStillHappen ||= reasonOf(error) !== "STALE_KEY";
          const serverSalt = await askForSalt({ after: checkpoint, userId });
          if (serverSalt !== salt) throw new OtherSaltError(serverSalt);
        }
        if (attempt < MAX_ATTEMPTS) continue;
        if (!isOutOfDate) throw error;
        throw new PasswordChangeError(
          "Your entries keep changing, so your password wasn't changed. Try again when no other device is in use."
        );
      }
    }
  } catch (error) {
    // Perhaps by an earlier attempt.
    if (error instanceof OtherSaltError && error.salt === newSalt) return;
    if (!mayStillHappen) await discardPendingKey(newSalt);
    throw error;
  }
}

/**
 * Every entry as the server has it now, except those without text. They come
 * from the server and not from this device, which may not have the latest, or
 * may not be the tab that syncs.
 *
 * @throws OtherSaltError if the server has another salt. Its entries may even
 *   be another account's, if someone else has signed in.
 */
async function fetchEntries(salt: string) {
  const entries = new Map<string, SyncEntry>();
  let checkpoint = 0;
  let isLast = false;
  while (!isLast) {
    const page = await rpc.sync.pull({ after: checkpoint, limit: PULL_PAGE });
    if (page.salt !== salt) throw new OtherSaltError(page.salt);
    page.entries.forEach((entry) => entries.set(entry.id, entry));
    checkpoint = page.checkpoint;
    isLast = page.entries.length < PULL_PAGE;
  }
  return { entries: [...entries.values()], checkpoint };
}

/**
 * Encrypts the text of entries with another key.
 *
 * @throws PasswordChangeError if one can't be decrypted, because nothing could
 *   read it after the change.
 */
async function reencrypt(entries: SyncEntry[], key: CryptoKey) {
  const reencrypted: { id: string; ciphertext: string; iv: string }[] = [];
  for (const { id, ciphertext, iv, salt } of entries) {
    if (!ciphertext) continue;
    const text = await decryptEntry({ ciphertext, iv: iv ?? "", salt }).catch(
      () => {
        throw new PasswordChangeError(
          "One of your entries can't be decrypted, so your password can't be changed until you delete that entry."
        );
      }
    );
    const encrypted = await cipher.encrypt(text, key);
    reencrypted.push({
      id,
      ciphertext: toBase64(encrypted.ciphertext),
      iv: toBase64(encrypted.iv),
    });
  }
  return reencrypted;
}

/**
 * Asks the server for the salt until it answers, which decides whether a
 * password change happened. The app says that it isn't known meanwhile.
 */
async function askForSalt({ after, userId }: { after: number; userId: string }) {
  store.dispatch(setPasswordChangeUnknown(true));
  try {
    for (let delay = 1000; ; delay = Math.min(delay * 2, 30_000)) {
      try {
        return (await rpc.sync.pull({ after, limit: 1 })).salt;
      } catch (error) {
        console.error("Unable to ask for the salt", (error as Error)?.name);
      }
      await waitOrOnline(delay);
      if (getSessionUser()?.id !== userId) {
        throw new Error("The user has signed out");
      }
    }
  } finally {
    store.dispatch(setPasswordChangeUnknown(false));
  }
}

const toBase64 = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes as Uint8Array).toString("base64");

const reasonOf = (error: unknown) =>
  error instanceof ORPCError
    ? (error.data as { reason?: string } | undefined)?.reason
    : undefined;

/**
 * Whether the server has said that it won't do it. After any other error, or a
 * STALE_KEY, which an earlier attempt can cause, only its salt tells.
 */
const isRefusal = (error: unknown) =>
  error instanceof ORPCError &&
  error.code !== "INTERNAL_SERVER_ERROR" &&
  reasonOf(error) !== "STALE_KEY";
