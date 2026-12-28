import type { SyncEntry } from "common/sync/schemas.ts";
import { getSessionUser } from "src/services/authClient";
import { createAutosave } from "src/services/autosave";
import {
  EntryDeletedError,
  loadEntry,
  saveEntry,
} from "src/services/sync/entries";
import { isUnsaved, noteSaved, noteUnsaved } from "src/services/unsaved";
import { createObjectId } from "src/utils/objectId";

export type EntryState = "loading" | "editable" | "undecryptable" | "deleted";

interface EntryEditingOptions {
  /** The entry to open, or null for a new one. */
  id: string | null;
  /** What the editor has now. */
  readEditor(): { plaintext: string; prompt: SyncEntry["prompt"] };
  /** Replaces the editor's text. It mustn't count as an edit. */
  showInEditor(plaintext: string): void;
  onStateChange(state: EntryState): void;
  /**
   * Whether a character is being composed, such as in Japanese. The text can't
   * be replaced then, so call refresh() when that ends.
   */
  isComposing(): boolean;
}

const RETRY_DELAY = 1000;
/** A save waits for the account to open. The user is told if it's this long. */
const SLOW_SAVE = 3000;

/**
 * Connects an editor to one entry: saves what is typed, and shows what another
 * device or tab changes, unless something is typed that isn't saved yet. That
 * typing stays, and saving it sets the other version aside.
 *
 * A save that fails is tried again until it succeeds, even after the user has
 * left the entry. The app warns about it meanwhile (`unsaved.ts`).
 */
export function openEntry({
  id: existingId,
  readEditor,
  showInEditor,
  onStateChange,
  isComposing,
}: EntryEditingOptions) {
  const editor = {};
  // Before the first save, so that a slow one can't create a second entry.
  const id = existingId ?? createObjectId();
  const userId = getSessionUser()?.id;
  /** The version in the editor. Null until there is one on the device. */
  let baseContentId: string | null = null;
  let state: EntryState = existingId ? "loading" : "editable";
  let isOpen = true;
  let edits = 0;
  let savedEdits = 0;

  function setState(next: EntryState) {
    if (state === next) return;
    state = next;
    if (isOpen) onStateChange(state);
  }

  const autosave = createAutosave({
    read: () => ({ ...readEditor(), edit: edits }),
    async save(contents) {
      while (!(await trySaving(contents))) {
        // The next save has the latest text. An editor that is closed can't
        // give it, so these contents are kept.
        if (isOpen) return autosave.schedule();
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY));
        if (!isUnsaved(editor)) return;
      }
      // Something may have changed elsewhere while there was unsaved typing.
      refresh();
    },
  });

  /** Returns false if it failed, and should be tried again. */
  async function trySaving({ plaintext, prompt, edit }) {
    const warn = () => noteUnsaved(editor, { hasFailed: true });
    const slow = setTimeout(warn, SLOW_SAVE);
    try {
      const saved = await saveEntry({
        id,
        plaintext,
        prompt,
        baseContentId,
        userId,
      });
      baseContentId = saved.contentId;
    } catch (error) {
      if (!(error instanceof EntryDeletedError)) {
        console.error(`Unable to save entry ${id}`, (error as Error)?.name);
        warn();
        return false;
      }
      setState("deleted");
    } finally {
      clearTimeout(slow);
    }
    savedEdits = edit;
    if (edits === savedEdits) noteSaved(editor);
    return true;
  }

  async function showStoredVersion() {
    const isNew = !existingId && baseContentId === null;
    if (!isOpen || isNew || edits !== savedEdits) return;
    const before = { edits, baseContentId };
    // Read here and not taken from the list, which can be behind a save.
    const stored = await loadEntry(id);
    if (!isOpen || edits !== before.edits) return;
    if (baseContentId !== before.baseContentId) return;
    if (isComposing()) return;

    if (!stored) return setState("deleted");
    if (stored.contentId === baseContentId) return;
    if (stored.plaintext === null) {
      // The text on screen stays, if there is one.
      if (state === "loading") setState("undecryptable");
      return;
    }
    showInEditor(stored.plaintext);
    baseContentId = stored.contentId;
    setState("editable");
  }

  let refreshing: Promise<void> | null = null;
  let refreshAgain = false;

  function refresh() {
    refreshAgain = true;
    refreshing ??= showChanges();
    return refreshing;
  }

  async function showChanges() {
    try {
      while (refreshAgain) {
        refreshAgain = false;
        await showStoredVersion();
      }
    } catch (error) {
      console.error(`Unable to load entry ${id}`, (error as Error)?.name);
      if (isOpen) setTimeout(refresh, RETRY_DELAY);
    }
    // Right after the loop, so that no request falls in between.
    refreshing = null;
  }
  refresh();

  return {
    id,
    /** The user changed the text. */
    edited() {
      if (state !== "editable") return;
      edits++;
      noteUnsaved(editor);
      autosave.schedule();
    },
    /**
     * Shows the stored version, if it's newer and nothing is unsaved. Resolves
     * when that is done.
     */
    refresh,
    /**
     * Saves what isn't saved yet, and leaves the editor alone from now on.
     * Resolves once everything is saved.
     */
    close() {
      isOpen = false;
      return autosave.saveNow();
    },
  };
}
