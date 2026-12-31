// Reads and writes the entries on this device. The replication sends what is
// written here to the server afterwards, if it's marked as `dirty`.
import type { SyncEntry } from "common/sync/schemas.ts";
import {
  decryptEntry,
  encryptEntry,
  keepKeyStored,
  typedTime,
} from "src/services/keyring";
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

/** The entry isn't the one any more that the user was looking at. */
export class EntryChangedError extends Error {
  name = "EntryChangedError";

  constructor() {
    super("The entry has changed");
  }
}

/** A state of an entry that the user was shown. */
export type SeenVersion = Pick<LocalEntry, "contentId" | "status">;

/** The stored text was typed after the one that was to be saved. */
class NewerTextError extends Error {
  name = "NewerTextError";
}

/** Fails for a deleted entry. Its row can still be there, or be removed. */
function refuseDeleted({ status, _deleted }: Stored) {
  if (_deleted || status === "DELETED") throw new EntryDeletedError();
}

const isSame = (stored: Stored, seen: SeenVersion) =>
  !stored._deleted &&
  stored.contentId === seen.contentId &&
  stored.status === seen.status;

interface SaveOptions {
  id: string;
  plaintext: string;
  /** The prompt that a new entry answers. */
  prompt: SyncEntry["prompt"];
  /** The version the editor started from, or null for a new entry. */
  baseContentId: string | null;
  /** Whose entry it is, for a save that can come after the account changed. */
  userId?: string;
  /** When the text was typed, if that isn't now. */
  typedAt?: string;
  /**
   * Whether a text that was typed later than this one stays in place, and this
   * one is set aside. Asked when the text is written.
   */
  yieldsToNewer?(): boolean;
  /**
   * What the user saw when they chose this text. If the entry is anything else
   * by now, nothing is saved or set aside.
   */
  onlyOver?: SeenVersion;
}

/**
 * Saves an entry's text on this device, creating the entry if it's new. If the
 * stored text isn't the version the editor started from, that text is set aside
 * first, or this one is, with `yieldsToNewer`.
 *
 * @returns The `contentId` of the saved version, or `baseContentId` if the
 *   text was set aside.
 * @throws EntryDeletedError if the entry was deleted. The text is set aside.
 * @throws EntryChangedError if it isn't the version in `onlyOver`.
 */
export async function saveEntry({
  id,
  plaintext,
  prompt,
  baseContentId,
  userId,
  typedAt = new Date().toISOString(),
  yieldsToNewer = () => false,
  onlyOver,
}: SaveOptions): Promise<{ contentId: string | null }> {
  const db = await untilReady(userId);
  const text = await encryptEntry(plaintext, { typedAt });
  const { contentId, salt } = text;
  // The time of typing, so that a late save doesn't look newer than it is.
  const changes = { ...text, updatedAt: typedAt, dirty: true };
  const newEntry: LocalEntry = {
    id,
    status: "ACTIVE",
    prompt,
    version: 0,
    trashedAt: null,
    createdAt: typedAt,
    ...changes,
  };

  // Another tab may have changed the password and dropped this key. Before the
  // entry is stored, so that the tab that syncs can read it, and again after
  // that, because only then does the other tab see that the key is in use.
  await keepKeyStored(salt);
  const found = await read(db.entries.findOne(id));
  try {
    if (!found && onlyOver) throw new EntryChangedError();
    if (!found && baseContentId !== null) throw new EntryDeletedError();
    const doc = found ?? (await db.entries.insertIfNotExists(newEntry));
    if (doc.contentId === contentId) return { contentId };

    await doc.incrementalModify(async (stored: Stored) => {
      if (onlyOver && !isSame(stored, onlyOver)) throw new EntryChangedError();
      refuseDeleted(stored);
      // Compared here and not before, because a pull can store another
      // device's text at any moment until this is written.
      if (stored.contentId !== baseContentId) {
        const isNewer = typedTime(stored) > Date.parse(typedAt);
        if (isNewer && yieldsToNewer()) throw new NewerTextError();
        await setAside(db, stored, "edited");
      }
      return { ...stored, ...changes };
    });
  } catch (error) {
    if (error instanceof NewerTextError) {
      const { createdAt } = found ?? newEntry;
      await setAside(db, { ...newEntry, createdAt }, "edited");
      return { contentId: baseContentId };
    }
    if (error instanceof EntryDeletedError) {
      const { createdAt } = found ?? newEntry;
      await setAside(db, { ...newEntry, createdAt }, "deleted");
    }
    throw error;
  } finally {
    // The entry is saved even if this fails.
    await keepKeyStored(salt).catch(() => {});
  }
  return { contentId };
}

interface CopyOptions {
  /** The version of an entry whose text the new entry gets. */
  version: LocalEntry;
  /** Its text, decrypted. */
  plaintext: string;
  /** Whose entry it is. */
  userId?: string;
}

/**
 * Makes a new entry from a version of another one. Making it again changes
 * nothing, as long as the new entry still has that text: its id is derived from
 * the version, and it keeps the `contentId`, because it's the very same text.
 *
 * @returns The new entry's id.
 */
export async function saveCopy({ version, plaintext, userId }: CopyOptions) {
  const db = await untilReady(userId);
  const { contentId, prompt, createdAt } = version;
  const { ciphertext, iv, salt } = await encryptEntry(plaintext);
  await keepKeyStored(salt);
  for (let attempt = 0; ; attempt++) {
    const copy = await db.entries.insertIfNotExists({
      id: await copyId({ version, attempt }),
      contentId,
      status: "ACTIVE",
      ciphertext,
      iv,
      salt,
      prompt,
      version: 0,
      trashedAt: null,
      createdAt,
      updatedAt: new Date().toISOString(),
      dirty: true,
    });
    if (copy.contentId !== contentId || copy.status === "DELETED") continue;
    // As in saveEntry(), and it's saved even if this fails.
    await keepKeyStored(salt).catch(() => {});
    return copy.id;
  }
}

/** The id for a copy of a version. The next attempt gives another one. */
async function copyId({
  version: { id, contentId },
  attempt,
}: {
  version: LocalEntry;
  attempt: number;
}) {
  const name = new TextEncoder().encode(`${id}:${contentId}:${attempt}`);
  const hash = await crypto.subtle.digest("SHA-256", name);
  return Buffer.from(hash).toString("hex").slice(0, 24);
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
