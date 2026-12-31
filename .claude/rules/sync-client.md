---
paths:
  - "apps/web/src/services/sync/**"
  - "apps/web/src/services/{entryEditing,autosave,unsaved,journal,rpcConnection}*.ts"
  - "apps/web/src/components/{QuillEditor,JournalView}.tsx"
  - "apps/web/src/components/JournalGrid/columns.tsx"
  - "apps/web/src/components/modals/{PreviousPassword,UndecryptableJournals,DecryptionError,DeleteEntryModal}.tsx"
  - "apps/web/src/store/network*.ts"
  - "patches/rxdb*"
---

# Entries on the device

The app reads and writes entries in an RxDB database in IndexedDB, one per account (`sync/database.ts`), still encrypted. `replication.ts` syncs it with the server's `sync` router, in one tab at a time.

## Storing and syncing (`services/sync`)

- **`account.ts` opens and closes the database.** `stopAccount()` also closes it, or the tab would go on being the one that syncs. RxDB is large, so load this folder with `import()`, once a user has signed in, and import only from `rxdb/plugins/core`, `storage-dexie` and `replication`.
- **`entries.ts` has every write.** Each marks the entry as `dirty`, which is what gets it sent, and sets a new `updatedAt`. New text gets a new `contentId`, which starts with the time of typing (`typedTime` in `keyring.ts`); a change of status doesn't.
- **Never `remove()` an entry.** `deleteEntryForever` sets `DELETED` and clears its text, so that the deletion is synced. It only takes entries from the Trash, whose page asks first.
- **Nothing the user wrote is replaced without being kept.** `saveEntry` is told which version the editor started from. If the stored one is another, that is copied to `setAside` first, inside the same `incrementalModify`, because a pull can land at any moment.
- **A page from the server is stored only if its `salt` is the current key's** (`fetchPage`). Otherwise it's from after a password change, or from another account's session. Its checkpoint isn't stored either, so it's pulled again once there is a key.
- **An edit whose key isn't on this device doesn't sync** (`refused` with `UNKNOWN_KEY`), and doesn't hold up the others. `PreviousPassword` asks for the password from when it was written. "Skip for now" (`setAsideLockedEdits`) copies it to `setAside`, still encrypted, and only that copy, or the note that it was discarded, lets the server's version take its place (`isGivenUp`). So it's stored somewhere at any time, wherever this is interrupted.
- `status.ts` decides the status icon. While something typed couldn't even be saved, `selectNetworkStatus` says that instead.
- `journalStore` is the cache of older versions of the app. It's only cleared, after the first full pull and with the keys when logging out.

Traps in RxDB:

- **Read with `read(query)`** (`database.ts`), not `.exec()`: RxDB reuses a query that failed once, and it then fails for ever.
- **Re-encrypt in the push handler, never in a `modifier`.** A `modifier` runs once per batch, so retries would go on sending the old version. One must also never return null.
- A call that was under way when the connection was lost can fail only once it's back. So `resync()`, which `account.ts` calls then, also ends the wait before a failed call is made again.
- A failing push also holds back the pulls, so on `STALE_KEY` the replication stops until there is a key.
- Each version is noted in `sent` before it's sent, so that an answer that was lost isn't taken for a conflict.
- `count()` needs an index. Use `find()` to count `dirty` entries.
- **`patches/rxdb@17.8.0.patch` lets a database be opened again after the browser failed to open it once.** RxDB keeps the failed attempt, so every later one failed too until the page was reloaded, and nothing typed was stored. `openDatabase` reads from each collection, because RxDB doesn't report that one couldn't be opened. After an upgrade, make the patch again if `database.test.ts` fails without it, and run `replication.random.test.ts` with more seeds.

## Decrypted entries (`services/journal.ts`)

- They're only in memory: the `"journal"` query and the FlexSearch index, updated with each entry that changes, in any tab or on any device. Until `loaded` is true, an empty list doesn't mean that there are no entries.
- An entry that fails to decrypt doesn't block the app. `processJournal` flags it `decryptionFailed`, `reportDecryptionFailures` opens `UndecryptableJournals` once for new failures, and **the editor opens it read-only, so that autosave can't overwrite its ciphertext**. Only when every entry fails (a wrong key) does the blocking `DecryptionError` appear.
- An entry whose key isn't on the device isn't reported, because the app asks for the password. While the key is being looked for (`awaitKey`), entries keep the text they had.
- Quill is loaded outside the decryption, and tried again, so a chunk that fails to load never makes an entry look undecryptable.

## Autosave (`entryEditing.ts`, `autosave.ts`, `unsaved.ts`)

- An entry is saved on the device a second after its last edit, and right away when the user leaves it within the app. A new one has its final id from the start, so a slow first save can't create a second one.
- Each opened entry has its own `openEntry`, whose saves go to that entry even if they finish after another one is opened. When the entry changes elsewhere, it shows the new text, keeping the cursor, unless something typed isn't saved yet.
- **Never give an editor a save loop of its own**, or an older text could replace a newer one. `unsaved.ts` holds one text (`EntryText`) per account and entry while it isn't saved, and `saveText` runs one save at a time for it, always of the latest contents. An entry that is opened again meanwhile shares that text.
- A save that fails, or waits for more than 3 seconds, is tried again until it succeeds, even after the user has left the entry. Every page then shows an alert. If the database can't be opened, saves fail until `setKey` has opened it, instead of waiting unseen.
- What an open editor shows always stays: a save of it sets the other version aside, however late it is. Only a late save whose editor is closed yields to a text that was typed after it, and is set aside. A save never brings back a `DELETED` entry: the text is set aside.
- While anything is unsaved, the last second's typing included, the browser asks before it closes the tab. If the user closes it anyway, that is lost.
