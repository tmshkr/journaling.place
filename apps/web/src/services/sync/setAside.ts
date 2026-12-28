import {
  currentSalt,
  keepKeyStored,
  reencryptEntry,
} from "src/services/keyring";
import {
  type JournalDatabase,
  type LocalEntry,
  read,
  type SetAsideEntry,
} from "./database";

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
    id: `${entry.id}:${entry.contentId}`,
    entryId: entry.id,
    entry,
    reason,
    createdAt: new Date().toISOString(),
  });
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
