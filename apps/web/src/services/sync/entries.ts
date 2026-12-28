// Reads and writes the entries on this device. The replication sends what is
// written here to the server afterwards, if it's marked as `dirty`.
import type { SyncEntry } from "common/sync/schemas.ts";
import { decryptEntry, encryptEntry } from "src/services/keyring";
import { type LocalEntry, read } from "./database";
import { untilReady } from "./ready";
import { setAside } from "./setAside";

type Stored = LocalEntry & { _deleted?: boolean };

/** The entry was permanently deleted, here or on another device. */
export class EntryDeletedError extends Error {
  name = "EntryDeletedError";

  constructor() {
    super("The entry was deleted");
  }
}

/** Fails for a deleted entry. Its row can still be there, or be removed. */
function refuseDeleted({ status, _deleted }: Stored) {
  if (_deleted || status === "DELETED") throw new EntryDeletedError();
}

interface SaveOptions {
  id: string;
  plaintext: string;
  /** The prompt that a new entry answers. */
  prompt: SyncEntry["prompt"];
  /** The version the editor started from, or null for a new entry. */
  baseContentId: string | null;
  /** Whose entry it is, for a save that can come after the account changed. */
  userId?: string;
}

/**
 * Saves an entry's text on this device, creating the entry if it's new. If the
 * stored text isn't the version the editor started from, that text is set aside
 * first.
 *
 * @returns The `contentId` of the saved version.
 * @throws EntryDeletedError if the entry was deleted. The text is set aside.
 */
export async function saveEntry({
  id,
  plaintext,
  prompt,
  baseContentId,
  userId,
}: SaveOptions): Promise<{ contentId: string }> {
  const db = await untilReady(userId);
  const text = await encryptEntry(plaintext);
  const { contentId } = text;
  const now = new Date().toISOString();
  const changes = { ...text, updatedAt: now, dirty: true };
  const newEntry: LocalEntry = {
    id,
    status: "ACTIVE",
    prompt,
    version: 0,
    trashedAt: null,
    createdAt: now,
    ...changes,
  };

  const found = await read(db.entries.findOne(id));
  try {
    if (!found && baseContentId !== null) throw new EntryDeletedError();
    const doc = found ?? (await db.entries.insertIfNotExists(newEntry));
    if (doc.contentId === contentId) return { contentId };

    await doc.incrementalModify(async (stored: Stored) => {
      refuseDeleted(stored);
      // Compared here and not before, because a pull can store another
      // device's text at any moment until this is written.
      if (stored.contentId !== baseContentId) {
        await setAside(db, stored, "edited");
      }
      return { ...stored, ...changes };
    });
  } catch (error) {
    if (error instanceof EntryDeletedError) {
      const createdAt = found?.createdAt ?? now;
      await setAside(db, { ...newEntry, createdAt }, "deleted");
    }
    throw error;
  }
  return { contentId };
}

/**
 * The current version of an entry's text, or null if the entry was deleted.
 * `plaintext` is null if none of the keys on this device decrypts it.
 */
export async function loadEntry(id: string) {
  const db = await untilReady();
  const doc = await read(db.entries.findOne(id));
  if (!doc || doc.status === "DELETED") return null;

  const { contentId, ciphertext, iv, salt } = doc;
  // Old entries can be without text.
  if (!ciphertext || !iv) return { contentId, plaintext: "" };
  const plaintext = await decryptEntry({ ciphertext, iv, salt }).catch(
    () => null
  );
  return { contentId, plaintext };
}

/** Changes an entry without giving it a new text, so it keeps its contentId. */
async function changeStatus(
  id: string,
  change: (stored: Stored, now: string) => Partial<LocalEntry>
) {
  const db = await untilReady();
  const doc = await read(db.entries.findOne(id));
  if (!doc) throw new EntryDeletedError();
  await doc.incrementalModify((stored: Stored) => {
    refuseDeleted(stored);
    const now = new Date().toISOString();
    return { ...stored, ...change(stored, now), updatedAt: now, dirty: true };
  });
}

/** Moves an entry to the trash. */
export function trashEntry(id: string) {
  return changeStatus(id, (_, now) => ({ status: "TRASHED", trashedAt: now }));
}

/** Takes an entry out of the trash. */
export function restoreEntry(id: string) {
  return changeStatus(id, () => ({ status: "ACTIVE", trashedAt: null }));
}

/**
 * Deletes an entry's text for good. Its row stays until the server confirms
 * the deletion.
 *
 * @throws If the entry isn't in the trash.
 */
export async function deleteEntryForever(id: string) {
  try {
    await changeStatus(id, ({ status }) => {
      if (status !== "TRASHED") throw new Error("The entry isn't in the trash");
      return { status: "DELETED", ciphertext: null, iv: null, prompt: null };
    });
  } catch (error) {
    // It already is, such as by another tab.
    if (!(error instanceof EntryDeletedError)) throw error;
  }
}
