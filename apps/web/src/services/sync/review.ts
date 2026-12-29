// Shows the user the versions of entries that were set aside, and carries out
// what they choose. Whatever goes wrong on the way, a version is only removed
// once its text is stored in an entry, or the user has discarded it.
import type { RxDocument } from "rxdb/plugins/core";
import { getAccountUser } from "src/services/authClient";
import {
  decryptEntry,
  typedTime,
  UnknownKeyError,
} from "src/services/keyring";
import { saveTyped } from "src/services/unsaved";
import {
  type JournalDatabase,
  type LocalEntry,
  read,
  type SetAsideEntry,
} from "./database";
import {
  EntryChangedError,
  saveCopy,
  saveEntry,
  type SeenVersion,
} from "./entries";
import { untilReady } from "./ready";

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
  reason: SetAsideEntry["reason"];
  prompt: LocalEntry["prompt"];
  /** When its text was typed, in milliseconds. */
  typedAt: number;
  /** The entry as it is now, or null if it was deleted. */
  entry:
    | (SeenVersion &
        ReadText & {
          typedAt: number;
          /** Text was typed in it that can't be stored at the moment. */
          isUnsaved: boolean;
        })
    | null;
  /** The entry's text already is this very version. */
  isInPlace: boolean;
  /** Whether it can take the place of the entry's text. */
  canUse: boolean;
}

/** What the user has chosen, and what they were looking at. */
export interface ReviewChoice {
  /** The version's id. */
  id: string;
  /** The entry as it was shown, or null if it was shown as deleted. */
  shown: SeenVersion | null;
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
  if (!row) return null;

  const version = versionOf(row);
  const entry = await findEntry(db, row.entryId);
  const mine = await readText(version);
  const theirs = entry && {
    contentId: entry.contentId,
    status: entry.status,
    typedAt: typedTime(entry),
    isUnsaved: unsavedIds.includes(entry.id),
    ...(await readText(entry)),
  };
  const isInPlace = entry?.contentId === version.contentId;
  return {
    id,
    reason: row.reason,
    prompt: version.prompt,
    typedAt: typedTime(version),
    ...mine,
    entry: theirs,
    isInPlace,
    canUse:
      !isInPlace &&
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
  if (!row) throw new ChangedMeanwhileError();
  const entry = await findEntry(db, row.entryId);
  if (
    entry?.contentId !== shown?.contentId ||
    entry?.status !== shown?.status
  ) {
    throw new ChangedMeanwhileError();
  }
  return row;
}

/**
 * Puts a version in place of its entry's text, as a new edit. The text that it
 * replaces isn't kept, because the user has seen both. The entry's status stays,
 * so one in the trash isn't restored.
 *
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
  await row.incrementalRemove();
}

/**
 * Makes an entry of its own from a version, with the prompt that it answers. If
 * two tabs do this, or it's repeated after a failure, there is still only one.
 *
 * @returns The new entry's id.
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
  await row.incrementalRemove();
  return id;
}

/**
 * Removes a version for good.
 *
 * @throws ChangedMeanwhileError if the entry or the version isn't what the user
 *   saw. Nothing has changed then.
 */
export async function discardVersion(choice: ReviewChoice) {
  const row = await findUnchanged(choice, getAccountUser()?.id);
  await row.incrementalRemove();
}
