const SAVE_DELAY = 1000;

interface AutosaveOptions<Contents> {
  // Called right before a save, so that it gets the latest contents.
  read: () => Contents;
  // Has to handle its own errors.
  save: (contents: Contents) => Promise<void>;
}

export type Autosave = ReturnType<typeof createAutosave>;

// Saves an entry a second after its last edit. Only one save runs at a time,
// so an edit made during a save is saved after it.
export function createAutosave<Contents>({
  read,
  save,
}: AutosaveOptions<Contents>) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastSave = Promise.resolve();

  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(saveNow, SAVE_DELAY);
  }

  // Saves right away, if there are unsaved edits.
  function saveNow() {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    const contents = read();
    lastSave = lastSave.then(() => save(contents));
  }

  // Drops unsaved edits, and waits for saves that have already started.
  function cancel() {
    if (timer) clearTimeout(timer);
    timer = null;
    return lastSave;
  }

  return { schedule, saveNow, cancel };
}
