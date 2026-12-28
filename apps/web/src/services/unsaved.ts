// Keeps track of what is typed but not saved on this device yet, on the page or
// from an entry that the user has left. The app warns about it, and the browser
// asks before it closes the tab.
import { store } from "src/store";
import { setSaveFailed } from "src/store/network";

/** Each editor that has something unsaved, and whether saving it has failed. */
const unsaved = new Map<object, { hasFailed: boolean }>();
let onSettled: (() => void)[] = [];

function askBeforeClosing(event: BeforeUnloadEvent) {
  event.preventDefault();
  // Older browsers only look at this.
  event.returnValue = true;
}

function noteChange() {
  // Only while it's needed, because browsers don't cache a page that has it.
  if (unsaved.size) window.addEventListener("beforeunload", askBeforeClosing);
  else window.removeEventListener("beforeunload", askBeforeClosing);

  const states = [...unsaved.values()];
  store.dispatch(setSaveFailed(states.some(({ hasFailed }) => hasFailed)));
  if (states.every(({ hasFailed }) => hasFailed)) {
    onSettled.splice(0).forEach((resolve) => resolve());
  }
}

/** Notes that an editor has text that isn't saved, or couldn't be. */
export function noteUnsaved(editor: object, { hasFailed = false } = {}) {
  const before = unsaved.get(editor);
  // It stays failed until it's saved. This is called for each key typed, so it
  // does nothing more unless something has changed.
  if (before && (before.hasFailed || !hasFailed)) return;
  unsaved.set(editor, { hasFailed });
  noteChange();
}

/** Notes that everything in an editor is saved. */
export function noteSaved(editor: object) {
  if (unsaved.delete(editor)) noteChange();
}

export function isUnsaved(editor: object) {
  return unsaved.has(editor);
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
