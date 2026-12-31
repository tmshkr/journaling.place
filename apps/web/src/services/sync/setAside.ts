import type { PushRow } from "common/sync/schemas.ts";
import {
  currentSalt,
  hasKeyFor,
  isKeyStored,
  keepKeyStored,
  reencryptEntry,
} from "src/services/keyring";
import {
  type JournalDatabase,
  type LocalEntry,
  read,
  type SetAsideReason,
} from "./database";

const rowId = ({ id, contentId }: LocalEntry) => `${id}:${contentId}`;

/**
 * Keeps a version of an entry for the user to review. Call it before anything
 * replaces that version, so that closing the tab can't lose it. Keeping the
 * same version again changes nothing.
 */
export async function setAside(
  db: JournalDatabase,
  version: LocalEntry & { _deleted?: boolean },
  reason: SetAsideReason
) {
  const { _deleted, ...entry } = version;
  await db.setAside.insertIfNotExists({
    id: rowId(entry),
    entryId: entry.id,
    entry,
    reason,
    createdAt: new Date().toISOString(),
  });
}

/**
 * Whether an entry on this device still has the text of a version that was set
 * aside, and the server hasn't confirmed it. It would be sent, if the user
 * hasn't given it up.
 */
export const isPending = (
  { contentId }: LocalEntry,
  entry: LocalEntry | null | undefined
) => !!entry?.ciphertext && entry.dirty && entry.contentId === contentId;

/**
 * Notes that the user doesn't want a version whose text an entry still has
 * (`isPending`), and drops its text. The tab that syncs then has the server's
 * version take the entry's place.
 */
export async function markDiscarded(db: JournalDatabase, id: string) {
  const row = await read(db.setAside.findOne(id));
  await row?.incrementalModify((stored) => ({
    ...stored,
    reason: "discarded",
    entry: { ...stored.entry, ciphertext: null, iv: null },
  }));
  // It may be about to send the text, if the key is here.
  const refusal = await read(db.refused.findOne(id.split(":")[0]));
  await refusal?.incrementalPatch({ isAnswered: true });
}

/** Removes the notes about versions whose text no entry has any more. */
export async function forgetDiscarded(db: JournalDatabase) {
  const rows = await read(
    db.setAside.find({ selector: { reason: "discarded" } })
  );
  for (const row of rows) {
    const entry = await read(db.entries.findOne(row.entryId));
    if (!isPending(row.entry, entry)) await row.incrementalRemove();
  }
}

/** Which of the entries have the very version in place that was set aside. */
export async function findSetAside(db: JournalDatabase, entries: LocalEntry[]) {
  const rows = await read(db.setAside.findByIds(entries.map(rowId)));
  return entries.filter((entry) => rows.has(rowId(entry)));
}

/** Whether no key on this device decrypts the entry's text. */
export async function isLocked({ ciphertext, salt }: LocalEntry) {
  return !!ciphertext && !hasKeyFor(salt) && !(await isKeyStored(salt));
}

/**
 * Whether the user has given up an edit, so that the server's version is to
 * take its place: it was set aside, and either needs an earlier password or was
 * discarded. This is told from what is stored, so that it holds wherever the
 * app was interrupted.
 *
 * @param base The server's version that the entry was made from, if any. If
 *   that has the entry's text, there is no edit of the text to give up.
 */
export async function isGivenUp(
  db: JournalDatabase,
  entry: LocalEntry,
  base: PushRow["base"]
) {
  // A deletion is still sent.
  if (!entry.ciphertext || entry.contentId === base?.contentId) return false;
  const row = await read(db.setAside.findOne(rowId(entry)));
  if (!row) return false;
  return row.reason === "discarded" || isLocked(entry);
}

/**
 * Encrypts the versions that were set aside with the current key, after a
 * password change. One that can't be decrypted stays as it is.
 */
export async function reencryptSetAside(db: JournalDatabase) {
  for (const row of await read(db.setAside.find())) {
    const { ciphertext, iv, salt } = row.entry;
    if (!ciphertext || !iv || salt === currentSalt()) continue;
    const text = await reencryptEntry({ ciphertext, iv, salt }).catch(
      () => null
    );
    if (!text) continue;
    await row.incrementalModify((stored) => ({
      ...stored,
      entry: { ...stored.entry, ...text },
    }));
    await keepKeyStored(text.salt);
  }
}
