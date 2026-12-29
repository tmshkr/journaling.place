# Offline-first journals

Tickets: [offline-first sync](https://app.clickup.com/t/wdu9v7f9xa) and
[Migrate tRPC to oRPC](https://app.clickup.com/t/wdu9v7f8ut), which comes first. The sync ticket's
acceptance criteria apply in full; this document records the decisions on top of them.

## Why

Losing the connection should never cost someone their writing. A signed-in user can open the app,
unlock it, and write, edit, trash, restore and permanently delete entries with no connection.
Changes sync when it returns, and the server still never sees any text.

## Where things stand (46aee9b)

- `journalStore` is a read cache. Saves go straight to the server over tRPC.
- The app can't open offline: there's no service worker, `_app.tsx` needs a live session, and
  `prompt/[id].tsx` and `index.tsx` use `getServerSideProps`.
- `authorizedProcedure` checks the salt before a write, not in its transaction, so a save with the
  old key can land just after a password change.
- That check compares against the salt from when the client connected. The client reconnects by
  itself, and gets the new salt when it does, so a tab with the old key passes the check after any
  reconnect.
- `updatePassword` writes journals without changing `updatedAt`.
- `logout` clears all local data.

## Approaches

1. **Sync only.** Edits survive a restart, but the app needs a connection to open. Less work, but
   closing the tab offline locks the user out until they reconnect.
2. **Sync, and opening offline (chosen).** Adds a service worker, a remembered account and offline
   prompt pages. It's the only one that fully meets "why".

## Delivery

Three stacked PRs, each planned separately when the one before it is settled.

### 1. oRPC migration

- Same procedures, inputs, outputs, errors and authorization, over WebSockets. No behaviour change.
- The salt is still captured once per connection.
- tRPC is served beside oRPC for a short time, so tabs that are already open keep working. A small
  separate PR removes it once the new client has been deployed.
- Document how the procedures could be exposed through OpenAPI for Swift and Kotlin clients.

### 2. Local-first sync

**On the device**
- RxDB with Dexie storage, one database per account. It holds ciphertext, IV and metadata only;
  decrypted text and the search index stay in memory.
- Every save, trash, restore and permanent delete is a local write. A new entry gets its MongoDB
  ObjectId before its first save.
- The page tells apart "Saved on this device", "Syncing" and "Couldn't sync".
- `journalStore` is retired only once the new store has been filled.
- `cryptoStore` gains a `keyring` of keys by salt. Its `key` and `salt` stay as they are. Each entry
  records the salt of the key it was encrypted with, so it can be read before and after a password
  change.
- Lock, logout and account changes stop replication, clear decrypted state and ignore late callbacks.

**On the server**
- `Journal` gains `version` and `syncSeq`, with an index on `(authorId, syncSeq)`.
- There's no migration to run. `pull`, like every write, first numbers any of the user's entries that
  lack a number, or that older code has changed since they got one, which it finds by comparing `iv`
  and `status` with the copies saved at the last numbering (`stampedIv`, `stampedStatus`). This also
  covers old pods during a deploy, and a rollback.
- Each version of an entry's text has a random `contentId`. A password change re-encrypts every entry
  but keeps its `contentId`; otherwise every edit made offline before it would look like a conflict.
- Each write increments a counter on the user's document, takes the result as its `syncSeq`, and
  checks the salt the client's key was made from, all in one transaction. The client sends that salt
  with its writes, because the one from when it connected can be newer than its key. Writes for one user conflict on
  that document, so sequence order is commit order, and no save can slip past a password change.
- `updatePassword` and any remaining tRPC writers use the same counter.
- Pulls are ascending by `syncSeq` and include deletion markers. After a commit, and on reconnect,
  clients get a signal scoped to their account to pull from their checkpoint.
- The sync procedures check only the session, not the salt from when the client connected, so that a
  device that was connected during a password change still learns of it, from a `STALE_KEY` refusal or
  the salt that a pull sends. Writes check the client's own salt, as above.
- A push of an entry whose text is too large for the database is refused as `TOO_LARGE`, with the
  entry's id. A client sets aside any entry that the server names in a refusal, and doesn't retry it
  forever.
  The entry stays on the device, and the app tells the user that it isn't synced.
- A client also limits each push by size, well under the WebSocket's 100 MiB message limit: a larger
  message closes the connection without naming an entry.
- Retried creates and lost acknowledgements don't create duplicates or false conflicts.

**Conflicts**
- If two devices edit the same entry, the server's version stays in place. The other version is kept
  beside it, encrypted, for the user to review. Neither is silently overwritten.
- The exception is an entry that changes elsewhere while it's open in the editor with unsaved typing.
  The typing stays in the editor and is saved, and the *other* version is kept for review, because
  keeping the server's in place would swap the text under the user's cursor.
- The user reviews the versions that were kept, one at a time beside the entry's text, and uses one,
  saves it as a new entry, or discards it. Nothing is removed before its text is stored or discarded.
- Permanent deletion always wins. Only a `TRASHED` entry can be deleted, so an offline trash and
  delete must reach the server as two ordered transitions even if they collapse into one document.
- Only `DELETED` maps to RxDB's `_deleted`; `TRASHED` is an ordinary, restorable state.

**Password changes**
- Changing the password needs a connection, and syncs pending edits first.
- On another device, unsynced edits stay encrypted with the old key, which is kept until the user
  enters the new password. They're then re-encrypted and synced, and only then is the old key dropped.

**Checking a password**
- The account has a key check: a fixed text, encrypted with the user's key. A password is right if its
  key decrypts it, so an account without entries doesn't accept any password on a second device. The
  check is always written, replaced or removed in the same write as the salt.
- A password that fails the check is still accepted if it decrypts a recent entry, or one on the
  device: earlier, a mistyped password could be used, and what it wrote can only be read with it.
- Accounts from before this get one from a device that has every entry synced and can read them all.
  One with an unreadable entry never does, because it may have two passwords in use. For those, a
  password is right if it decrypts a recent entry.
- If there is neither a check nor an entry, nothing can tell a typo. The user then has to enter the
  password twice, as for a new one, and its check is saved before anything else, so from then on every
  other password is refused.

**Logout**
- With unsynced edits, logging out warns first. If the user continues, those edits are kept,
  encrypted, for that account only, and the key is removed.
- Only the server can end the session. Until it's known that it has, nothing is removed.

**Accounts**
- One account at a time per browser profile. A sign-in link for another account is refused while
  someone is signed in. If another one does sign in, such as after the session expired, the last
  account's keys are removed, but only once its typed text is stored.
- An expired session isn't a logout. The entries stay open, and writing goes on.

### 3. Opening offline

- A service worker serves the app's pages and assets. It never caches API responses that hold
  account data.
- The device remembers which account last signed in, so the app can open and unlock without a
  session check. The server still authorizes every sync.
- "Offline" and "signed out" are different: a failed session check doesn't sign anyone out, but a
  session the server rejects does stop syncing.
- Prompts already on the device open offline.

## Not included

- First sign-in, password changes and fetching new prompts without a connection.
- Merging the text of two conflicting versions automatically.
- Native mobile clients.

## Must never happen

- Plaintext in RxDB, IndexedDB, a sync payload or a log.
- An entry saved with an old key replacing one encrypted with the new key.
- A permanently deleted entry coming back.
- An unsynced edit discarded without the user choosing to.

## Testing

The ticket lists the cases. Handlers and `updatePassword` are covered with Vitest, and transactions,
ordering and concurrent writes against a real replica set, because the Prisma mock can't show them.
Two-device, restart and account-switch cases are Playwright tests in `packages/e2e/tests`.

## Left to the builder

Names, file layout, the conflict review screen's look (following the notebook design), the signal's
transport (oRPC event iterator, fed by Change Streams if writes outside the handlers need it), and
service worker tooling.
