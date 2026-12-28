import type { SyncEntry } from "common/sync/schemas.ts";
import { getSessionUser } from "src/services/authClient";
import { createAutosave } from "src/services/autosave";
import {
  EntryDeletedError,
  loadEntry,
  saveEntry,
} from "src/services/sync/entries";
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
  onSaved(): void;
  /** The text is only in the editor. Saving it is tried again. */
  onSaveFailed(): void;
}

const RETRY_DELAY = 1000;

/**
 * Connects an editor to one entry: saves what is typed, and shows what another
 * device or tab changes, unless something is typed that isn't saved yet. That
 * typing stays, and saving it sets the other version aside.
 */
export function openEntry({
  id: existingId,
  readEditor,
  showInEditor,
  onStateChange,
  onSaved,
  onSaveFailed,
}: EntryEditingOptions) {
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
    async save({ plaintext, prompt, edit }) {
      try {
        // The last save can come after another account has signed in.
        if (getSessionUser()?.id !== userId) {
          throw new Error("Another account is signed in");
        }
        const saved = await saveEntry({ id, plaintext, prompt, baseContentId });
        baseContentId = saved.contentId;
        savedEdits = edit;
        if (isOpen) onSaved();
      } catch (error) {
        if (error instanceof EntryDeletedError) {
          savedEdits = edit;
          setState("deleted");
          return;
        }
        console.error(`Unable to save entry ${id}`, (error as Error)?.name);
        if (!isOpen) return;
        onSaveFailed();
        autosave.schedule();
        return;
      }
      // Something may have changed elsewhere while there was unsaved typing.
      refresh();
    },
  });

  async function showStoredVersion() {
    const isNew = !existingId && baseContentId === null;
    if (!isOpen || isNew || edits !== savedEdits) return;
    const before = { edits, baseContentId };
    // Read here and not taken from the list, which can be behind a save.
    const stored = await loadEntry(id);
    if (!isOpen || edits !== before.edits) return;
    if (baseContentId !== before.baseContentId) return;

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

  let isRefreshing = false;
  let refreshAgain = false;

  async function refresh() {
    refreshAgain = true;
    if (isRefreshing) return;
    isRefreshing = true;
    try {
      while (refreshAgain) {
        refreshAgain = false;
        await showStoredVersion();
      }
    } catch (error) {
      console.error(`Unable to load entry ${id}`, (error as Error)?.name);
      if (isOpen) setTimeout(refresh, RETRY_DELAY);
    } finally {
      isRefreshing = false;
    }
  }
  refresh();

  return {
    id,
    /** The user changed the text. */
    edited() {
      if (state !== "editable") return;
      edits++;
      autosave.schedule();
    },
    /** Shows the stored version, if it's newer and nothing is unsaved. */
    refresh,
    /** Saves what isn't saved yet, and leaves the editor alone from now on. */
    close() {
      isOpen = false;
      autosave.saveNow();
    },
  };
}
