// Leaves the keys on this device to the account that signs in: only one account
// at a time has any here. The entries of the others stay, encrypted.
import {
  getKeysOwner,
  listAllSalts,
  listChanges,
  removeKeysExcept,
  setKeysOwner,
} from "src/services/keyring";
import { hasLocks, tabsWithUnsavedText } from "src/services/locks";
import {
  closeOtherTabs,
  runLogout,
  saveInOtherTabs,
} from "src/services/logoutTabs";
import { hasUnsavedOf } from "src/services/unsaved";

// It brings RxDB along, which a visitor who isn't signed in doesn't need.
const loadAccount = () => import("src/services/sync/account");

/** A tab has typed text of the last account, which only its key saves. */
export class OtherAccountTextError extends Error {
  name = "OtherAccountTextError";

  constructor() {
    super("A tab has text of another account that isn't stored");
  }
}

/** Another tab is logging out, or removing the last account's keys. */
export class TabBusyError extends Error {
  name = "TabBusyError";

  constructor() {
    super("Another tab is logging out or changing the account");
  }
}

interface NewOwner {
  /** The account that the server says is signed in now. */
  userId: string;
  /** The salt that the server has for it. */
  serverSalt: string | null;
}

/**
 * Removes the keys of the account that was signed in before, if it was another
 * one. Its tabs store what is typed in them first, and close, as in a logout.
 * Nothing is lost that its password can't bring back.
 *
 * @throws OtherAccountTextError if a tab can't store its text, or doesn't
 *   answer. Nothing has changed then, and the user has to go to that tab.
 * @throws TabBusyError if it can't start now.
 */
export async function takeOverKeys(newOwner: NewOwner) {
  const { userId } = newOwner;
  const lastUserId = await getKeysOwner();
  if (lastUserId === userId) return;
  if (!(await findOthersKeys(newOwner)).hasAny) {
    await setKeysOwner(userId).catch((error) => {
      if (lastUserId) throw error;
      // The keys of an older version can be used as before, such as when
      // there's no space left to note whose they are.
      console.error("Unable to note whose the keys are", error?.name);
    });
    return;
  }

  let isDone = false;
  await runLogout(async () => {
    await removeOthersKeys(newOwner);
    isDone = true;
  });
  if (!isDone) throw new TabBusyError();
}

/**
 * Whether a tab, this one included, still has text of the last account, so that
 * takeOverKeys() can't succeed yet. Unlike a try, it doesn't keep the other tabs
 * from typing. False if the browser can't tell.
 */
export async function isLastTextLeft(userId: string) {
  const lastUserId = await getKeysOwner();
  if (!lastUserId || lastUserId === userId) return false;
  return !!(await tabsWithUnsavedText(lastUserId))?.length;
}

async function removeOthersKeys(newOwner: NewOwner) {
  const { userId } = newOwner;
  const lastUserId = await getKeysOwner();
  // Another tab was first.
  if (lastUserId === userId) return;

  const { tabs, unsavedIds, isComplete } = await saveInOtherTabs(
    lastUserId ?? undefined
  );
  // Text of the new account doesn't matter, but only the locks say whose it is.
  const isLeftElsewhere =
    lastUserId && hasLocks()
      ? await isLastTextLeft(userId)
      : unsavedIds.length > 0 || !isComplete;
  const isLeftHere = !!lastUserId && hasUnsavedOf(lastUserId);
  if (isLeftElsewhere || isLeftHere) throw new OtherAccountTextError();
  await closeOtherTabs(tabs, { exceptUserId: userId });

  const { ownSalts } = await findOthersKeys(newOwner);
  await removeKeysExcept(ownSalts);
  // Last, so that it starts again if it's interrupted.
  await setKeysOwner(userId);
}

/**
 * Tells the account's own keys from those of others. An older version of the
 * app didn't note whose they are, but salts are random, so a key is the
 * account's if the server has its salt, or one of the account's entries or
 * password changes does.
 */
async function findOthersKeys({ userId, serverSalt }: NewOwner) {
  const changes = await listChanges(userId);
  const ownSalts = new Set(changes.map(({ salt }) => salt));
  const salts = await listAllSalts();
  for (const salt of salts) {
    if (salt === serverSalt || (await isUsedByOwnEntries(salt))) {
      ownSalts.add(salt);
    }
  }
  return { ownSalts, hasAny: salts.some((salt) => !ownSalts.has(salt)) };
}

async function isUsedByOwnEntries(salt: string) {
  const { findSamples } = await loadAccount();
  return (await findSamples(salt)).length > 0;
}
