// Gives an account from before there were key checks one, from a device that has
// the key.
import { canDecrypt, createKeyCheck } from "src/services/keyCheck";
import { getCurrentKey } from "src/services/keyring";
import { rpc } from "src/services/rpc";
import { type JournalDatabase, read } from "./database";

interface AddOptions {
  /** The open account's, once it has every entry from the server. */
  db: JournalDatabase;
  /** Aborted when the account is closed. */
  signal: AbortSignal;
}

/**
 * Saves a key check for the current key, if the account has none. Only if that
 * key decrypts every entry: with one that has another key, the account has two
 * passwords, and it isn't known which one the user goes by. So it waits until
 * everything is synced, because the server may have another text for an entry
 * that was edited here.
 *
 * @returns Whether it has to be called again once every edit is synced.
 * @throws If the server can't be reached or refuses it. It can be called again
 *   when the connection is back.
 */
export async function addMissingKeyCheck({
  db,
  signal,
}: AddOptions): Promise<boolean> {
  const current = getCurrentKey();
  if (!current) return false;
  const { key, salt } = current;
  const stored = await rpc.sync.getKeyCheck(undefined, { signal });
  if (stored.salt !== salt || stored.keyCheck) return false;
  if ((await findDirty(db)).length) return true;
  for (const sample of await findSamplesIn(db, salt)) {
    if (!(await canDecrypt(key, sample))) return false;
  }
  const keyCheck = await createKeyCheck(key);
  // Another device may be first, and then that one's check stays. If another
  // account has signed in, the server refuses this one's salt.
  await rpc.sync.addKeyCheck({ salt, keyCheck }, { signal });
  return false;
}

/** The entries with changes that the server hasn't confirmed. */
export const findDirty = (db: JournalDatabase) =>
  read(db.entries.find({ selector: { dirty: true } }));

/** The texts in a database that were encrypted with the key for a salt. */
export async function findSamplesIn(db: JournalDatabase, salt: string) {
  const inPlace = await read(db.entries.find({ selector: { salt } }));
  const setAside = await read(db.setAside.find());
  const entries = [
    ...inPlace.map((doc) => doc.toMutableJSON()),
    ...setAside.map((doc) => doc.toMutableJSON().entry),
  ];
  return entries.flatMap((entry) => {
    const { ciphertext, iv } = entry;
    return entry.salt === salt && ciphertext && iv ? [{ ciphertext, iv }] : [];
  });
}
