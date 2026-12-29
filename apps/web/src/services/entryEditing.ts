import type { SyncEntry } from "common/sync/schemas.ts";
import { getAccountUser } from "src/services/authClient";
import { saveText } from "src/services/autosave";
import { loadEntry } from "src/services/sync/entries";
import { createText, findUnsaved, noteUnsaved } from "src/services/unsaved";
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

const SAVE_DELAY = 1000;
const RETRY_DELAY = 1000;

/**
 * Connects an editor to one entry: saves what is typed, and shows what another
 * device or tab changes, unless something is typed that isn't saved yet. That
 * typing stays on screen, and saving it sets the other version aside, however
 * late the save is. Only the text of an editor that was closed can be set aside
 * itself, if its save is late and the stored text was typed after it.
 *
 * It saves a second after the last edit. A save that fails is tried again until
 * it succeeds, even after the user has left the entry (`autosave.ts`). Opening
 * the entry again meanwhile shows the unsaved text and goes on from it.
 */
export function openEntry({
  id: existingId,
  readEditor,
  showInEditor,
  onStateChange,
  isComposing,
}: EntryEditingOptions) {
  // Before the first save, so that a slow one can't create a second entry.
  const id = existingId ?? createObjectId();
  const userId = getAccountUser()?.id;
  const unsaved = findUnsaved({ userId, id });
  const text = unsaved ?? createText({ userId, id });
  let state: EntryState = existingId ? "loading" : "editable";
  let isOpen = true;
  let typedAt = "";
  let timer: ReturnType<typeof setTimeout> | null = null;

  function setState(next: EntryState) {
    if (state === next) return;
    state = next;
    if (isOpen) onStateChange(state);
  }

  /** Takes the typed text out of the editor, and saves it. */
  function save() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
      const { plaintext, prompt } = readEditor();
      text.contents = {
        plaintext,
        // A page that opens the entry again may not know it.
        prompt: prompt ?? text.contents?.prompt ?? null,
        typedAt,
        edit: text.edits,
      };
    }
    return saveText(text);
  }

  async function showStoredVersion() {
    const { edits, baseContentId } = text;
    const isNew = !existingId && baseContentId === null;
    if (!isOpen || isNew || edits !== text.savedEdits) return;
    // Read here and not taken from the list, which can be behind a save.
    const stored = await loadEntry(id);
    if (!isOpen || edits !== text.edits) return;
    if (baseContentId !== text.baseContentId) return;
    if (isComposing()) return;

    if (!stored) return setState("deleted");
    if (stored.contentId === baseContentId) return;
    if (stored.plaintext === null) {
      // The text on screen stays, if there is one.
      if (state === "loading") setState("undecryptable");
      return;
    }
    showInEditor(stored.plaintext);
    text.baseContentId = stored.contentId;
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

  const editor = {
    save: () => void save(),
    // Something may have changed elsewhere while there was unsaved typing.
    onSaved: () => void refresh(),
    onDeleted: () => setState("deleted"),
  };
  text.editor = editor;
  if (unsaved?.contents) {
    showInEditor(unsaved.contents.plaintext);
    setState("editable");
  }
  refresh();

  return {
    id,
    /** The user changed the text. */
    edited() {
      if (state !== "editable") return;
      text.edits++;
      typedAt = new Date().toISOString();
      noteUnsaved(text);
      if (timer) clearTimeout(timer);
      timer = setTimeout(save, SAVE_DELAY);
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
      if (text.editor === editor) text.editor = null;
      return save();
    },
  };
}
