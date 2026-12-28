// Keeps what is typed but not saved on this device yet, one text per entry, on
// the page or from an entry that the user has left. The app warns about it, and
// the browser asks before it closes the tab.
import type { SyncEntry } from "common/sync/schemas.ts";
import { store } from "src/store";
import { setSaveFailed } from "src/store/network";

export interface Contents {
  plaintext: string;
  prompt: SyncEntry["prompt"];
  /** When it was typed. */
  typedAt: string;
  /** The number of the last edit in it. */
  edit: number;
}

/**
 * An entry's text on its way to the device's storage. The editors that have the
 * entry open one after another share it while it isn't saved, so that there is
 * one save at a time, always of the latest text.
 */
export interface EntryText {
  userId: string | undefined;
  id: string;
  /** The stored version that the text started from. Null if there is none. */
  baseContentId: string | null;
  /** What has to be saved next. An open editor can have newer text. */
  contents: Contents | null;
  edits: number;
  savedEdits: number;
  hasFailed: boolean;
  /** Settles when everything in `contents` is saved. */
  saving: Promise<void> | null;
  /** Tells the editor that has the entry open now, if any. */
  editor: { save(): void; onSaved(): void; onDeleted(): void } | null;
}

type Owner = Pick<EntryText, "userId" | "id">;

const unsaved = new Map<string, EntryText>();
let onSettled: (() => void)[] = [];

const keyOf = ({ userId, id }: Owner) => `${userId}/${id}`;

export function createText({ userId, id }: Owner): EntryText {
  return {
    userId,
    id,
    baseContentId: null,
    contents: null,
    edits: 0,
    savedEdits: 0,
    hasFailed: false,
    saving: null,
    editor: null,
  };
}

/** The entry's text that isn't saved, if there is one. */
export function findUnsaved(owner: Owner) {
  return unsaved.get(keyOf(owner));
}

/** Whether anything that was typed, in any entry, isn't saved. */
export function hasUnsaved() {
  return unsaved.size > 0;
}

export function isUnsaved(text: EntryText) {
  return findUnsaved(text) === text;
}

function askBeforeClosing(event: BeforeUnloadEvent) {
  event.preventDefault();
  // Older browsers only look at this.
  event.returnValue = true;
}

function noteChange() {
  // Only while it's needed, because browsers don't cache a page that has it.
  if (unsaved.size) window.addEventListener("beforeunload", askBeforeClosing);
  else window.removeEventListener("beforeunload", askBeforeClosing);

  const texts = [...unsaved.values()];
  store.dispatch(setSaveFailed(texts.some(({ hasFailed }) => hasFailed)));
  if (texts.every(({ hasFailed }) => hasFailed)) {
    onSettled.splice(0).forEach((resolve) => resolve());
  }
}

/** Notes that a text has changes that aren't saved. */
export function noteUnsaved(text: EntryText) {
  // This is called for each key typed, so it mostly has to do nothing.
  if (isUnsaved(text)) return;
  text.hasFailed = false;
  unsaved.set(keyOf(text), text);
  noteChange();
}

/** Notes that saving a text failed. It stays failed until it's saved. */
export function noteFailed(text: EntryText) {
  // It can have been given up meanwhile.
  if (!isUnsaved(text) || text.hasFailed) return;
  text.hasFailed = true;
  noteChange();
}

/** Notes that everything in a text is saved. */
export function noteSaved(text: EntryText) {
  if (!isUnsaved(text)) return;
  unsaved.delete(keyOf(text));
  noteChange();
}

/**
 * Saves at once what is typed, instead of waiting until the user stops.
 *
 * @returns The entries with text that couldn't be saved, or not within a time.
 */
export async function saveTyped() {
  for (const { editor } of unsaved.values()) editor?.save();
  await waitForSaves();
  return [...unsaved.values()].map(({ id }) => id);
}

/** Gives up what isn't saved, such as when the user logs out. */
export function forgetUnsaved() {
  unsaved.clear();
  noteChange();
}

/**
 * Resolves when each save that is under way has succeeded or failed, or after a
 * time.
 */
export function waitForSaves(timeout = 2000) {
  return new Promise<void>((resolve) => {
    const isSettled = [...unsaved.values()].every(({ hasFailed }) => hasFailed);
    if (isSettled) return resolve();
    onSettled.push(resolve);
    setTimeout(resolve, timeout);
  });
}
