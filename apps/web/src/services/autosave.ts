// Saves the text of entries on this device, and tries again until that works.
import { EntryDeletedError, saveEntry } from "src/services/sync/entries";
import {
  type Contents,
  type EntryText,
  isUnsaved,
  noteFailed,
  noteSaved,
} from "src/services/unsaved";

const RETRY_DELAY = 1000;
/** A text is saved a second after it's typed, unless something goes wrong. */
const LATE_SAVE = 3000;
/** A save waits for the account to open. The user is told if it's this long. */
const SLOW_SAVE = 3000;

/**
 * Saves a text's `contents`. There is one save at a time for each text: what is
 * put in `contents` meanwhile is saved after it, on top of it. A save that
 * fails is tried again with the latest contents.
 *
 * @returns A promise that resolves once everything is saved, or given up.
 */
export function saveText(text: EntryText): Promise<void> {
  if (!text.saving && text.contents) text.saving = saveLatest(text);
  return text.saving ?? Promise.resolve();
}

async function saveLatest(text: EntryText) {
  let failed: Contents | null = null;
  while (text.contents) {
    const { contents } = text;
    if (await trySaving({ text, contents, isRetry: contents === failed })) {
      if (text.contents === contents) text.contents = null;
      continue;
    }
    failed = contents;
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY));
    if (!isUnsaved(text)) text.contents = null;
  }
  // Right after the loop, so that no contents fall in between.
  text.saving = null;
}

interface SaveAttempt {
  text: EntryText;
  contents: Contents;
  isRetry: boolean;
}

/** Returns false if it failed, and should be tried again. */
async function trySaving({ text, contents, isRetry }: SaveAttempt) {
  const { id, userId, baseContentId } = text;
  const { plaintext, prompt, typedAt, edit } = contents;
  const isLate = isRetry || Date.now() - Date.parse(typedAt) > LATE_SAVE;
  const slow = setTimeout(() => noteFailed(text), SLOW_SAVE);
  let isDeleted = false;
  try {
    const saved = await saveEntry({
      id,
      plaintext,
      prompt,
      baseContentId,
      userId,
      typedAt,
      // What an open editor shows is always what is stored in the end.
      yieldsToNewer: () => isLate && !text.editor,
    });
    text.baseContentId = saved.contentId;
  } catch (error) {
    if (!(error instanceof EntryDeletedError)) {
      console.error(`Unable to save entry ${id}`, (error as Error)?.name);
      noteFailed(text);
      return false;
    }
    isDeleted = true;
  } finally {
    clearTimeout(slow);
  }
  text.savedEdits = edit;
  if (text.edits === edit) noteSaved(text);
  if (isDeleted) text.editor?.onDeleted();
  else text.editor?.onSaved();
  return true;
}
