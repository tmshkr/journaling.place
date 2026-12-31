// Shows the user the versions of entries that were set aside, and carries out
// what they choose. Whatever goes wrong on the way, a version is only removed
// once its text is stored in an entry, or the user has discarded it.
import type { RxDocument } from "rxdb/plugins/core";
import { getAccountUser } from "src/services/authClient";
import { decryptEntry, typedTime, UnknownKeyError } from "src/services/keyring";
import { saveTyped } from "src/services/unsaved";
import {
  type JournalDatabase,
  type LocalEntry,
  read,
  type SetAsideEntry,
  type SetAsideReason,
} from "./database";
import {
  EntryChangedError,
  saveCopy,
  saveEntry,
  type SeenVersion,
} from "./entries";
import { untilReady } from "./ready";
import { isPending, markDiscarded } from "./setAside";

/** What the user saw of an entry when they chose. */
type ShownEntry = SeenVersion & {
  /**
   * The entry has the version's text, which isn't synced. If the user gives
   * that up, the server's version takes its place, or the entry goes if it
   * never synced.
   */
  isPending: boolean;
};

/** The entry or the version isn't what the user saw when they chose. */
export class ChangedMeanwhileError extends Error {
  name = "ChangedMeanwhileError";

  constructor() {
    super("The entry or its other version has changed");
  }
}

/**
 * Why a version can't be shown: no key on this device decrypts it (`locked`),
 * or it can't be decrypted though its key is here (`damaged`).
 */
export type ReadingProblem = "locked" | "damaged";

interface ReadText {
  /** A Quill Delta as JSON, or null if it can't be decrypted. */
  text: string | null;
  problem: ReadingProblem | null;
}

/** A version that was set aside, and what became of its entry, decrypted. */
export interface VersionToReview extends ReadText {
  id: string;
  reason: SetAsideReason;
  prompt: LocalEntry["prompt"];
  /** When its text was typed, in milliseconds. */
  typedAt: number;
  /** The entry as it is now, or null if it was deleted. */
  entry:
    | (ShownEntry &
        ReadText & {
          typedAt: number;
          /** The server has it as it is here. */
          isSynced: boolean;
          /** Text was typed in it that can't be stored at the moment. */
          isUnsaved: boolean;
        })
    | null;
  /** The entry already has this text, so there is nothing to choose. */
  isSameText: boolean;
  /** Whether it can take the place of the entry's text. */
  canUse: boolean;
}

/** What the user has chosen, and what they were looking at. */
export interface ReviewChoice {
  /** The version's id. */
  id: string;
  /** The entry as it was shown, or null if it was shown as deleted. */
  shown: ShownEntry | null;
}

async function readText(entry: LocalEntry): Promise<ReadText> {
  const { ciphertext, iv, salt } = entry;
  // Old entries can be without text.
  if (!ciphertext || !iv) return { text: "", problem: null };
  try {
    const text = await decryptEntry({ ciphertext, iv, salt });
    return { text, problem: null };
  } catch (error) {
    const isLocked = error instanceof UnknownKeyError;
    return { text: null, problem: isLocked ? "locked" : "damaged" };
  }
}

/** A copy, because what RxDB returns can't be stored again. */
const versionOf = (row: RxDocument<SetAsideEntry>) =>
  row.toMutableJSON().entry as LocalEntry;

async function findEntry(db: JournalDatabase, id: string) {
  const entry = await read(db.entries.findOne(id));
  return entry?.status === "DELETED" ? null : entry;
}

/**
 * Decrypts a version that was set aside, and its entry. What is typed in the
 * entry is stored first, so that it's part of what the user decides on.
 *
 * @returns Null if the version isn't there any more.
 */
export async function loadVersion(id: string): Promise<VersionToReview | null> {
  const userId = getAccountUser()?.id;
  const unsavedIds = await saveTyped();
  const db = await untilReady(userId);
  const row = await read(db.setAside.findOne(id));
  if (!row || row.reason === "discarded") return null;

  const version = versionOf(row);
  const entry = await findEntry(db, row.entryId);
  const mine = await readText(version);
  const theirs = entry && {
    contentId: entry.contentId,
    status: entry.status,
    isPending: isPending(version, entry),
    isSynced: !entry.dirty,
    typedAt: typedTime(entry),
    isUnsaved: unsavedIds.includes(entry.id),
    ...(await readText(entry)),
  };
  const isSameText =
    entry?.contentId === version.contentId ||
    // Such as after using the version, if it couldn't be removed then.
    (!!theirs &&
      mine.text !== null &&
      mine.text === theirs.text &&
      version.prompt?.id === entry?.prompt?.id);
  return {
    id,
    reason: row.reason,
    prompt: version.prompt,
    typedAt: typedTime(version),
    ...mine,
    entry: theirs,
    isSameText,
    canUse:
      !isSameText &&
      mine.text !== null &&
      // The user has to see what they replace.
      theirs !== null &&
      theirs.text !== null &&
      !theirs.isUnsaved,
  };
}

/** The version's row, if it and its entry are still what the user saw. */
async function findUnchanged(
  { id, shown }: ReviewChoice,
  userId: string | undefined
) {
  const db = await untilReady(userId);
  const row = await read(db.setAside.findOne(id));
  if (!row || row.reason === "discarded") throw new ChangedMeanwhileError();
  const entry = await findEntry(db, row.entryId);
  if (
    entry?.contentId !== shown?.contentId ||
    entry?.status !== shown?.status ||
    // It may have synced since.
    isPending(versionOf(row), entry) !== !!shown?.isPending
  ) {
    throw new ChangedMeanwhileError();
  }
  return row;
}

/** Removes a version, and has its entry give up the text if it still has it. */
async function clear(row: RxDocument<SetAsideEntry>, shown: ShownEntry | null) {
  if (shown?.isPending) {
    await markDiscarded(await untilReady(getAccountUser()?.id), row.id);
  } else {
    await row.incrementalRemove();
  }
}

/**
 * Clears a version whose text an entry has now. If that fails, the choice has
 * still been carried out, and the version can be cleared later.
 */
async function clearIfPossible(...args: Parameters<typeof clear>) {
  try {
    await clear(...args);
    return true;
  } catch (error) {
    console.error("Unable to clear a version", (error as Error)?.name);
    return false;
  }
}

/**
 * Puts a version in place of its entry's text, as a new edit. The text that it
 * replaces isn't kept, because the user has seen both. The entry's status stays,
 * so one in the trash isn't restored.
 *
 * @returns `isCleared`: false if the version couldn't be removed after that.
 * @throws ChangedMeanwhileError if either isn't what the user saw, or if it
 *   can't be used (`canUse`). Nothing has changed then.
 */
export async function useThisVersion(choice: ReviewChoice) {
  const userId = getAccountUser()?.id;
  // This also stores what was typed, or an open editor would go on from the
  // text that is replaced.
  const version = await loadVersion(choice.id);
  const row = await findUnchanged(choice, userId);
  const { shown } = choice;
  if (!shown || !version?.canUse || version.text === null) {
    throw new ChangedMeanwhileError();
  }
  try {
    await saveEntry({
      id: row.entryId,
      plaintext: version.text,
      prompt: version.prompt,
      baseContentId: shown.contentId,
      userId,
      onlyOver: shown,
    });
  } catch (error) {
    if (error instanceof EntryChangedError) throw new ChangedMeanwhileError();
    throw error;
  }
  return { isCleared: await clearIfPossible(row, shown) };
}

/**
 * Makes an entry of its own from a version, with the prompt that it answers. If
 * two tabs do this, or it's repeated after a failure, there is still only one.
 * An entry that still has the text (`isPending`) gives it up.
 *
 * @returns The new entry's id, and `isCleared` as useThisVersion() does.
 * @throws ChangedMeanwhileError if the entry or the version isn't what the user
 *   saw. Nothing has changed then.
 */
export async function saveAsNewEntry(choice: ReviewChoice) {
  const userId = getAccountUser()?.id;
  const row = await findUnchanged(choice, userId);
  const version = versionOf(row);
  const { text: plaintext } = await readText(version);
  if (plaintext === null) throw new Error("The version can't be decrypted");
  const id = await saveCopy({ version, plaintext, userId });
  return { id, isCleared: await clearIfPossible(row, choice.shown) };
}

/**
 * Removes a version for good. An entry that still has its text (`isPending`)
 * gives it up.
 *
 * @throws ChangedMeanwhileError if the entry or the version isn't what the user
 *   saw. Nothing has changed then.
 */
export async function discardVersion(choice: ReviewChoice) {
  const row = await findUnchanged(choice, getAccountUser()?.id);
  await clear(row, choice.shown);
}
