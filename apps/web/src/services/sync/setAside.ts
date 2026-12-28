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
  type SetAsideEntry,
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
  reason: SetAsideEntry["reason"]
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
 * Whether the user has given up an edit that needs an earlier password: it was
 * set aside, and the server's version is to take its place. This is told from
 * what is stored, so that it holds wherever the app was interrupted.
 */
export async function isGivenUp(db: JournalDatabase, entry: LocalEntry) {
  if (!(await isLocked(entry))) return false;
  return (await findSetAside(db, [entry])).length > 0;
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
