// Removes what a password change leaves behind on this device: versions that are
// still encrypted with an earlier key, and then the keys that nothing needs.
import {
  dropUnusedKeys,
  hasEarlierKeys,
  restoreKeys,
} from "src/services/keyring";
import {
  type JournalDatabase,
  listAccounts,
  openDatabase,
  read,
} from "./database";
import { reencryptSetAside } from "./setAside";

interface OpenAccount {
  userId: string;
  db: JournalDatabase;
}

/**
 * Encrypts the versions that were set aside with the current key, and then
 * drops every key that nothing on this device is encrypted with. If that can't
 * be told, it throws and keeps them all.
 */
export async function tidyKeys(account: OpenAccount) {
  await reencryptSetAside(account.db);
  if (!(await hasEarlierKeys())) return;
  const dropped = await dropUnusedKeys(await findSaltsInUse(account));
  if (!dropped.size) return;

  // Another tab may have saved something with an earlier key meanwhile.
  const inUse = await findSaltsInUse(account).catch((error) => {
    console.error("Unable to check the dropped keys", (error as Error)?.name);
    return new Set(dropped.keys());
  });
  await restoreKeys(dropped, inUse);
}

/** The salts of everything encrypted in the database of any account. */
async function findSaltsInUse({ userId, db }: OpenAccount) {
  const salts = new Set<string>();
  await addSalts(db, salts);
  for (const id of await listAccounts()) {
    if (id === userId) continue;
    const other = await openDatabase(id);
    try {
      await addSalts(other, salts);
    } finally {
      await other.close();
    }
  }
  return salts;
}

async function addSalts(db: JournalDatabase, salts: Set<string>) {
  // In this order, because a version that is set aside moves the same way.
  const entries = await read(db.entries.find());
  const refused = await read(db.refused.find());
  const setAside = await read(db.setAside.find());
  for (const version of [
    ...entries,
    ...refused.map(({ server }) => server),
    ...setAside.map(({ entry }) => entry),
  ]) {
    if (version?.ciphertext) salts.add(version.salt);
  }
}
