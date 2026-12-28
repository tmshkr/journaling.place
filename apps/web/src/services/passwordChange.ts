// Changes the password. The server replaces the salt and every entry in one
// step, and only if this device has re-encrypted exactly what it has. This
// module only finds out whether that happened: unlockAgain() then makes the new
// key current, as it does in the other tabs, and syncing brings the new versions
// to this device.
import { ORPCError } from "@orpc/client";
import type { SyncEntry } from "common/sync/schemas.ts";
import { getSessionUser, refreshSession } from "src/services/authClient";
import * as cipher from "src/services/cipher";
import { setKey, testPassword, unlockAgain } from "src/services/crypto";
import {
  addPendingKey,
  currentSalt,
  decryptEntry,
  discardPendingKey,
  forgetPendingChange,
  listPendingChanges,
} from "src/services/keyring";
import { isTooLarge } from "src/services/passwordChangeSize";
import { followPendingChanges } from "src/services/pendingChanges";
import { onConnectionChange, resetRpc, rpc } from "src/services/rpc";
import type { PendingEdits } from "src/services/sync/account";
import { hasUnsaved } from "src/services/unsaved";
import { store } from "src/store";
import { type PasswordChange, setPasswordChange } from "src/store/passwordChange";
import { waitOrOnline } from "src/utils/waitOrOnline";

// It brings RxDB along, which the settings page can do without until then.
const loadAccount = () => import("src/services/sync/account");

const SYNC_TIMEOUT = 30_000;
const POLL_TIME = 250;
const MAX_ATTEMPTS = 3;
const PULL_PAGE = 20;

interface ErrorDetails {
  status?: PasswordChange["status"];
  entryId?: string;
}

/**
 * The password wasn't changed, or, with the status "unknown", perhaps not. The
 * message tells the user why.
 */
export class PasswordChangeError extends Error {
  name = "PasswordChangeError";
  /** What the app shows about it. */
  outcome: PasswordChange;

  constructor(
    message: string,
    { status = "unchanged", entryId }: ErrorDetails = {}
  ) {
    super(message);
    this.outcome = { status, reason: message, entryId };
  }
}

/** The password that has to be entered to change it is wrong. */
export class IncorrectPasswordError extends Error {
  constructor() {
    super("Incorrect password");
  }
}

/** The server has another salt than the one that the change was based on. */
class OtherSaltError extends PasswordChangeError {
  constructor(public salt: string | null) {
    super(
      "Your password was already changed elsewhere, so it wasn't changed here.",
      { status: "changedElsewhere" }
    );
  }
}

const report = (change: PasswordChange | null) =>
  store.dispatch(setPasswordChange(change));

/**
 * Changes the password: re-encrypts every entry with a new key and has the
 * server replace them all at once. An edit made meanwhile, here or elsewhere,
 * is kept. If the reply is lost, this waits until the server says whether it
 * happened.
 *
 * The store has how far it is and how it ended, so that the app can show that
 * on every page.
 *
 * @throws IncorrectPasswordError if the old password is wrong.
 * @throws PasswordChangeError, with a message for the user, if the password
 *   wasn't changed, or if that isn't certain.
 */
export async function changePassword(oldPassword: string, newPassword: string) {
  const userId = getSessionUser()!.id;
  report(null);
  try {
    await checkAndChange({ oldPassword, newPassword, userId });
  } catch (error) {
    // The connection may be fine, and only the session is over.
    if (isUnauthorized(error)) await refreshSession();
    const isSignedIn = getSessionUser()?.id === userId;
    if (isSignedIn && !(error instanceof IncorrectPasswordError)) {
      report(outcomeOf(error));
    }
    throw error;
  }
}

function outcomeOf(error: unknown): PasswordChange {
  if (error instanceof PasswordChangeError) return error.outcome;
  console.error("Unable to change the password", (error as Error)?.name);
  return { status: "unchanged", reason: "Something went wrong. Try again." };
}

interface ChangeOptions {
  oldPassword: string;
  newPassword: string;
  userId: string;
}

async function checkAndChange({
  oldPassword,
  newPassword,
  userId,
}: ChangeOptions) {
  const salt = currentSalt();
  if (!salt) {
    throw new PasswordChangeError(
      "The app is still opening your journal. Try again in a moment."
    );
  }
  if (!(await testPassword(oldPassword))) throw new IncorrectPasswordError();
  await refuseWhilePending({ salt, userId });

  report({ status: "syncing" });
  const { countPendingEdits, pauseSyncing, startAccount } = await loadAccount();
  // It may still be opening.
  await startAccount(userId);
  await untilSynced(countPendingEdits);

  // Or it would find that the key is stale while this isn't done.
  await pauseSyncing();
  let isKeyStale = true;
  try {
    await replacePassword({ salt, newPassword, userId });
    // Now, because finding the key again can take a while.
    report({ status: "changed" });
  } catch (error) {
    isKeyStale = error instanceof OtherSaltError;
    throw error;
  } finally {
    // Syncing goes on, whatever happened.
    if (getSessionUser()) await (isKeyStale ? unlockAgain() : setKey());
  }
}

/**
 * With two changes from the same salt under way, the user couldn't tell which
 * new password it is once one of them has happened.
 */
async function refuseWhilePending({
  salt,
  userId,
}: {
  salt: string;
  userId: string;
}) {
  const changes = await listPendingChanges(userId);
  const unsettled = changes.filter(
    ({ from, isSettled }) => from === salt && !isSettled
  );
  if (!unsettled.length) return;
  followPendingChanges(unsettled);
  throw new PasswordChangeError(
    "It isn't known yet whether your last password change happened. Try again in a few minutes.",
    { status: "unknown" }
  );
}

/** Waits until the server has everything that was written on this device. */
async function untilSynced(countPendingEdits: () => Promise<PendingEdits>) {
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
      if (refused.length) throw refusedEntryError(refused[0]);
      if (!isConnected) {
        throw new PasswordChangeError(
          "There's no connection. Try again when you're connected."
        );
      }
      if (isSaved && !waiting) return;
      if (Date.now() >= deadline) {
        throw new PasswordChangeError(
          "Some entries haven't synced yet. Try again once they have."
        );
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_TIME));
    }
  } finally {
    stopListening();
  }
}

function refusedEntryError({ id, reason }: PendingEdits["refused"][number]) {
  const advice =
    reason === "TOO_LARGE"
      ? "One of your entries is too large to be synced. Shorten it, or delete it, from the Trash as well."
      : "The server doesn't accept one of your entries. Copy its text into a new entry, and delete the old one, from the Trash as well.";
  return new PasswordChangeError(`${advice} Then change your password.`, {
    entryId: id,
  });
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

  // A request that got no answer could still be carried out later on.
  let mayStillHappen = false;
  let checkpoint = 0;

  async function attempt() {
    // Or it would hide that it isn't known.
    if (!mayStillHappen) report({ status: "encrypting" });
    const pulled = await fetchEntries(salt);
    checkpoint = pulled.checkpoint;
    const entries = await reencrypt(pulled.entries, newKey);
    if (isTooLarge(entries)) {
      throw new PasswordChangeError(
        "Your journal is too large for its password to be changed. Nothing was changed."
      );
    }
    // Before the server has the salt, so that every tab finds the key for it,
    // also after a reload.
    await addPendingKey({
      salt: newSalt,
      key: newKey,
      userId,
      from: salt,
      sentAt: Date.now(),
    });
    if (!mayStillHappen) report({ status: "sending" });
    try {
      await send({ salt, newSalt, checkpoint, entries });
    } catch (error) {
      if (!isRefusal(error)) mayStillHappen = true;
      throw error;
    }
  }

  try {
    for (let attempts = 1; ; attempts++) {
      try {
        return await attempt();
      } catch (error) {
        if (error instanceof PasswordChangeError) throw error;
        const reason = reasonOf(error);
        if (reason !== "OUT_OF_DATE") {
          // An earlier attempt can cause STALE_KEY too.
          if (!mayStillHappen && reason !== "STALE_KEY") throw error;
          const serverSalt = await askForSalt({ after: checkpoint, userId });
          if (serverSalt !== salt) throw new OtherSaltError(serverSalt);
        }
        if (attempts < MAX_ATTEMPTS) continue;
        if (reason !== "OUT_OF_DATE") throw error;
        throw new PasswordChangeError(
          "Your entries keep changing. Try again when no other device is in use."
        );
      }
    }
  } catch (error) {
    if (error instanceof OtherSaltError) {
      // Perhaps by an earlier attempt.
      if (error.salt === newSalt) return;
      // The server refuses it from now on, but may have carried it out before
      // that, and then another tab may use the key.
      if (mayStillHappen) await forgetPendingChange(newSalt);
      else await discardPendingKey(newSalt);
      throw error;
    }
    if (!mayStillHappen) {
      await discardPendingKey(newSalt);
      throw error;
    }
    if (getSessionUser()?.id !== userId) throw error;
    console.error("Unable to change the password", (error as Error)?.name);
    throw new PasswordChangeError(
      "It isn't certain whether your password was changed. Remember both, the old one and the new one.",
      { status: "unknown" }
    );
  }
}

type ChangeInput = Parameters<typeof rpc.sync.changePassword>[0];

/** Sends the change. Without a connection, the reply may never come. */
async function send(input: ChangeInput) {
  const stopListening = onConnectionChange((connected) => {
    if (!connected) report({ status: "unknown" });
  });
  try {
    await rpc.sync.changePassword(input);
  } finally {
    stopListening();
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
          "One of your entries can't be decrypted, and nothing could read it after the change. Delete it, from the Trash as well, and then change your password.",
          { entryId: id }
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
  function requireSameUser() {
    if (getSessionUser()?.id !== userId) {
      throw new Error("The user has signed out");
    }
  }

  report({ status: "unknown" });
  for (let delay = 1000; ; delay = Math.min(delay * 2, 30_000)) {
    try {
      return (await rpc.sync.pull({ after, limit: 1 })).salt;
    } catch (error) {
      console.error("Unable to ask for the salt", (error as Error)?.name);
      if (isUnauthorized(error)) {
        await refreshSession();
        requireSameUser();
        // The connection keeps the session that it was opened with.
        resetRpc().catch(() => {});
      }
    }
    await waitOrOnline(delay);
    requireSameUser();
  }
}

const toBase64 = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes as Uint8Array).toString("base64");

const isUnauthorized = (error: unknown) =>
  error instanceof ORPCError && error.code === "UNAUTHORIZED";

const reasonOf = (error: unknown) =>
  error instanceof ORPCError
    ? (error.data as { reason?: string } | undefined)?.reason
    : undefined;

/** Whether the server has said that it didn't do it. */
const isRefusal = (error: unknown) =>
  error instanceof ORPCError && error.code !== "INTERNAL_SERVER_ERROR";
