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
import { createKeyCheck } from "src/services/keyCheck";
import {
  addPendingKey,
  currentSalt,
  decryptEntry,
  discardKey,
  listChanges,
  type PasswordChange,
  removeChange,
  saveChange,
  updateChange,
} from "src/services/keyring";
import {
  noteRunning,
  refreshServerSalt,
  writeChanges,
} from "src/services/passwordChangeRecords";
import { isTooLarge } from "src/services/passwordChangeSize";
import { onConnectionChange, resetRpc, rpc } from "src/services/rpc";
import { getServerSalt } from "src/services/serverSalt";
import type { PendingEdits } from "src/services/sync/account";
import { hasUnsaved } from "src/services/unsaved";
import { store } from "src/store";
import {
  type ChangeStep,
  endRunning,
  noteLostConnection,
  setRunning,
} from "src/store/passwordChange";
import { waitOrOnline } from "src/utils/waitOrOnline";

// It brings RxDB along, which the settings page can do without until then.
const loadAccount = () => import("src/services/sync/account");

const SYNC_TIMEOUT = 30_000;
const POLL_TIME = 250;
const MAX_ATTEMPTS = 3;
const PULL_PAGE = 20;

/** The password wasn't changed. The message tells the user why. */
export class PasswordChangeError extends Error {
  /** The entry that the message is about. */
  entryId?: string;

  constructor(message: string, { entryId }: { entryId?: string } = {}) {
    super(message);
    this.entryId = entryId;
  }
}

/** The old password is wrong, or can't be checked. The message says which. */
export class OldPasswordError extends Error {}

/** Another change was carried out. The message tells the user so. */
export class ChangedElsewhereError extends Error {
  constructor() {
    super("Your password had already been changed, so it wasn't changed again.");
  }
}

/**
 * The password wasn't changed, and no notice tells why: that couldn't be stored,
 * the server's salt isn't the one that the change was based on, or the account
 * isn't signed in. The message tells the user.
 */
export class UntoldRefusalError extends Error {
  constructor(reason: string) {
    super(`Your password wasn't changed. ${reason}`);
  }
}

/** The server may have changed the password, or may still do it. */
class UncertainError extends Error {
  constructor() {
    super("It isn't certain whether the password was changed");
  }
}

/** The server's entries aren't encrypted with the key that they should be. */
class OtherSaltError extends Error {}

/**
 * Changes the password: re-encrypts every entry with a new key and has the
 * server replace them all at once. An edit made meanwhile, here or elsewhere,
 * is kept. If the reply is lost, this waits until the server says whether it
 * happened.
 *
 * What becomes of it is stored with keyring.ts, for passwordNotices() to tell
 * in every tab, and the store has how far it is.
 *
 * @throws OldPasswordError, ChangedElsewhereError or UntoldRefusalError, whose
 *   messages aren't among those notices, so the caller has to show them.
 * @throws Another error if it wasn't changed, or if that isn't certain.
 */
export async function changePassword(oldPassword: string, newPassword: string) {
  const from = currentSalt();
  if (!from) {
    throw new OldPasswordError(
      "The app is still opening your journal. Try again in a moment."
    );
  }
  const user = getSessionUser();
  if (!user) {
    throw new UntoldRefusalError(
      "You aren't signed in to this account any more."
    );
  }
  const userId = user.id;
  const newSalt = window.crypto.getRandomValues(new Uint8Array(16));
  const change: PasswordChange = { userId, from, salt: toBase64(newSalt) };

  const noteEnd = noteRunning();
  let isConnected = true;
  function show(step: ChangeStep) {
    store.dispatch(setRunning({ userId, salt: change.salt, step }));
    if (!isConnected) store.dispatch(noteLostConnection());
  }
  const stopListening = onConnectionChange((connected) => {
    isConnected = connected;
    if (!connected) store.dispatch(noteLostConnection());
  });

  try {
    show("checking");
    if (!(await testPassword(oldPassword))) {
      throw new OldPasswordError("Incorrect password");
    }
    await writeChanges(() => endEarlierNotices(change));
    show("syncing");
    const newKey = await cipher.deriveKey(newPassword, newSalt);
    await syncAndReplace({ change, newKey, show });
  } catch (error) {
    // The connection may be fine, and only the session is over.
    if (isUnauthorized(error)) await refreshServerSalt();
    const isRefused = ![
      OldPasswordError,
      ChangedElsewhereError,
      UncertainError,
    ].some((type) => error instanceof type);
    if (!isRefused) throw error;
    const refusal = refusalFor(error);
    if (await noteRefusal(change, refusal)) throw error;
    throw new UntoldRefusalError(refusal.reason);
  } finally {
    stopListening();
    store.dispatch(endRunning(change.salt));
    noteEnd();
  }
}

const isSignedIn = (userId: string) => getSessionUser()?.id === userId;

async function endEarlierNotices({ userId, from }: PasswordChange) {
  for (const { salt, refusal } of await listChanges(userId)) {
    if (refusal) await removeChange(salt);
    else if (salt === from) await updateChange(salt, { dismissed: "changed" });
  }
}

type Refusal = NonNullable<PasswordChange["refusal"]>;

function refusalFor(error: unknown): Refusal {
  if (error instanceof PasswordChangeError) {
    return { reason: error.message, entryId: error.entryId };
  }
  console.error("Unable to change the password", (error as Error)?.name);
  return { reason: "Something went wrong. Try again." };
}

/** Stores why it didn't happen, and returns whether a notice tells the user. */
async function noteRefusal(change: PasswordChange, refusal: Refusal) {
  const { userId, from, salt } = change;
  try {
    await writeChanges(async () => {
      await saveChange({ ...change, refusal });
      await discardKey(salt);
    });
  } catch (error) {
    console.error("Unable to store the refusal", (error as Error)?.name);
    // Or what is stored would say that the change may still go through.
    await writeChanges(async () => {
      await removeChange(salt);
      await discardKey(salt);
    }).catch(() => {});
    return false;
  }
  // It's nothing to tell someone else who has signed in.
  return !isSignedIn(userId) || getServerSalt() === from;
}

/**
 * Notes that the server has the new salt, for as long as the session here is
 * older. It's the password that the user has just entered, even if one of
 * several earlier changes could have been carried out.
 */
async function noteConfirmation({ change, show }: ReplaceOptions) {
  show("confirmed");
  // It has happened, whatever fails here.
  await writeChanges(() =>
    updateChange(change.salt, { isConfirmed: true, isOneOfSeveral: false })
  ).catch((error) =>
    console.error("Unable to store the confirmation", error?.name)
  );
}

interface ReplaceOptions {
  change: PasswordChange;
  newKey: CryptoKey;
  /** Shows the user how far it is. */
  show(step: ChangeStep): void;
}

async function syncAndReplace(options: ReplaceOptions) {
  const { userId } = options.change;
  const { countPendingEdits, pauseSyncing, startAccount } = await loadAccount();
  // It may still be opening.
  await startAccount(userId);
  await untilSynced(countPendingEdits);

  // Or it would find that the key is stale while this isn't done.
  await pauseSyncing();
  let isKeyStale = true;
  try {
    await replacePassword(options);
    await noteConfirmation(options);
  } catch (error) {
    isKeyStale = error instanceof ChangedElsewhereError;
    throw error;
  } finally {
    // Syncing goes on, whatever happened. An error here says nothing about the
    // change, so it must not be taken for a refusal.
    if (isSignedIn(userId)) {
      await (isKeyStale ? unlockAgain() : setKey()).catch((error) =>
        console.error("Unable to find the current key", error?.name)
      );
    }
  }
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

/**
 * Returns once the server has the new salt.
 *
 * @throws UncertainError if it may still get it.
 */
async function replacePassword({ change, newKey, show }: ReplaceOptions) {
  const { userId, from, salt: newSalt } = change;
  let isStored = false;
  // A request that got no answer could still be carried out later on.
  let mayStillHappen = false;

  async function attempt() {
    // Or it would hide that it isn't known.
    if (!mayStillHappen) show("encrypting");
    const { entries, checkpoint } = await fetchEntries(from);
    const reencrypted = await reencrypt(entries, newKey);
    if (isTooLarge(reencrypted)) {
      throw new PasswordChangeError(
        "Your journal is too large for that. Delete entries that you don't need, from the Trash as well, and try again."
      );
    }
    // Before the server has the salt, so that every tab finds the key for it,
    // also after a reload.
    if (!isStored) await writeChanges(() => storeChange(change, newKey));
    isStored = true;
    if (!mayStillHappen) show("sending");
    try {
      await rpc.sync.changePassword({
        salt: from,
        newSalt,
        keyCheck: await createKeyCheck(newKey),
        checkpoint,
        entries: reencrypted,
      });
    } catch (error) {
      if (!isRefusal(error)) mayStillHappen = true;
      throw error;
    }
  }

  /** Whether the server has the new salt after an attempt failed. */
  async function hasHappened(error: unknown) {
    if (mayStillHappen) show("unanswered");
    const serverSalt = await askForSalt(userId);
    // The connection keeps the session that it was opened with.
    if (isUnauthorized(error)) resetRpc().catch(() => {});
    if (serverSalt === newSalt) return true;
    if (serverSalt !== from) throw new ChangedElsewhereError();
    return false;
  }

  try {
    for (let attempts = 1; ; attempts++) {
      try {
        return await attempt();
      } catch (error) {
        const isOutOfDate = reasonOf(error) === "OUT_OF_DATE";
        const isUnclear =
          mayStillHappen ||
          error instanceof OtherSaltError ||
          reasonOf(error) === "STALE_KEY";
        if (error instanceof PasswordChangeError) throw error;
        if (!isOutOfDate && !isUnclear) throw error;
        if (isUnclear && (await hasHappened(error))) return;
        if (attempts < MAX_ATTEMPTS) continue;
        if (!isOutOfDate) throw error;
        throw new PasswordChangeError(
          "Your entries keep changing. Try again when no other device is in use."
        );
      }
    }
  } catch (error) {
    if (!mayStillHappen || error instanceof ChangedElsewhereError) throw error;
    console.error("Unable to change the password", (error as Error)?.name);
    throw new UncertainError();
  }
}

/**
 * Whichever of several changes from the same salt the server carries out first,
 * it refuses the others. So the user has to be told that it may be any of them.
 */
async function storeChange(change: PasswordChange, key: CryptoKey) {
  const others = (await listChanges(change.userId)).filter(
    ({ from, refusal }) => from === change.from && !refusal
  );
  for (const { salt } of others) {
    await updateChange(salt, { isOneOfSeveral: true });
  }
  await addPendingKey(
    others.length ? { ...change, isOneOfSeveral: true } : change,
    key
  );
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
    if (page.salt !== salt) throw new OtherSaltError();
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
 * Asks for the user's salt until there is an answer, which decides whether a
 * password change happened. It asks with the session, because the API's answers
 * don't say whose salt it is, and someone else may have signed in.
 */
async function askForSalt(userId: string) {
  for (let delay = 1000; ; delay = Math.min(delay * 2, 30_000)) {
    const isFresh = await refreshServerSalt();
    if (!isSignedIn(userId)) throw new Error("The user has signed out");
    if (isFresh) return getServerSalt();
    await waitOrOnline(delay);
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
