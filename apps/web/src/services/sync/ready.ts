// The database of the account that is open, for code that writes entries.
import { currentSalt } from "src/services/keyring";
import type { JournalDatabase } from "./database";

interface OpenAccount {
  userId: string;
  db: JournalDatabase;
}

let opened: OpenAccount | null = null;
let failure: Error | null = null;
let waiting: {
  userId?: string;
  resolve(db: JournalDatabase): void;
  reject(error: Error): void;
}[] = [];

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

/**
 * Whether what is typed can be stored now, or only once the entries are open
 * and there is a key. After the session has expired, that takes a new sign-in.
 */
export const canStore = () => !!opened && !failure && !!currentSalt();

/**
 * Calls the listener when the entries are opened or closed, or can't be opened.
 *
 * @returns A function that removes the listener.
 */
export function onReadyChange(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

const otherAccountError = () => new Error("Another account is open");

/**
 * Resolves with the account's database once it's open and there is a key to
 * encrypt with. So what is typed while the app is still waiting for either is
 * saved as soon as it can be.
 *
 * @param userId The account that the write is for, if it can be made after
 *   another one is opened.
 * @throws If that account isn't the open one, if it's closed first, or if the
 *   database can't be opened. The last can work again later.
 */
export async function untilReady(userId?: string): Promise<JournalDatabase> {
  if (failure) throw failure;
  if (opened && userId && opened.userId !== userId) throw otherAccountError();
  if (opened && currentSalt()) return opened.db;
  return new Promise((resolve, reject) =>
    waiting.push({ userId, resolve, reject })
  );
}

/** Lets the writes that are waiting go on. */
export function setReady(account: OpenAccount) {
  opened = account;
  failure = null;
  for (const { userId, resolve, reject } of waiting.splice(0)) {
    if (userId && userId !== account.userId) reject(otherAccountError());
    else resolve(account.db);
  }
  notify();
}

function failWaiting(error: Error) {
  waiting.splice(0).forEach(({ reject }) => reject(error));
}

/** Fails the writes that are waiting, so that none lands in another account. */
export function setNotReady() {
  opened = null;
  failure = null;
  failWaiting(new Error("The account isn't open"));
  notify();
}

/** Fails every write until setReady(), because the entries can't be opened. */
export function setOpenFailed(error: Error) {
  failure = error;
  failWaiting(error);
  notify();
}
