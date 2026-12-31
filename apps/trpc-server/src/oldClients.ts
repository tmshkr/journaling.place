/** What only a tab calls that was opened before local-first sync. */
const oldProcedures = new Set([
  "journal.createJournal",
  "journal.updateJournal",
  "journal.updateJournalStatus",
  "journal.getJournals",
  "user.updatePassword",
]);

const noted = new WeakSet<object>();

/**
 * Logs that a tab with the old code is still in use, once per connection and
 * without saying whose it is. docs/old-clients.md says what this is for.
 *
 * @param connection An object that stands for the connection, always the same.
 * @param procedure What it called, or `/trpc`, which only old clients use.
 */
export function noteOldClient(connection: object, procedure: string): void {
  if (noted.has(connection)) return;
  noted.add(connection);
  console.log(`Old client: ${procedure}`);
}

/** Whether only old clients call the procedure, such as `journal.getJournals`. */
export function isOldProcedure(procedure: string): boolean {
  return oldProcedures.has(procedure);
}
