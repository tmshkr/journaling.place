// The database of the account that is open, for code that writes entries.
import { currentSalt } from "src/services/keyring";
import type { JournalDatabase } from "./database";

let database: JournalDatabase | null = null;
let waiting: {
  resolve(db: JournalDatabase): void;
  reject(error: Error): void;
}[] = [];

/**
 * Resolves with the account's database once it's open and there is a key to
 * encrypt with. So what is typed while the app is still waiting for either is
 * saved as soon as it can be.
 *
 * @throws If the account is closed first.
 */
export async function untilReady(): Promise<JournalDatabase> {
  if (database && currentSalt()) return database;
  return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
}

/** Lets the writes that are waiting go on. */
export function setReady(db: JournalDatabase) {
  database = db;
  waiting.splice(0).forEach(({ resolve }) => resolve(db));
}

/** Fails the writes that are waiting, so that none lands in another account. */
export function setNotReady() {
  database = null;
  const error = new Error("The account isn't open");
  waiting.splice(0).forEach(({ reject }) => reject(error));
}
