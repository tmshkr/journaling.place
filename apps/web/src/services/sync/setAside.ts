import type { JournalDatabase, LocalEntry, SetAsideEntry } from "./database";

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
