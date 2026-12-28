# Local-First Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every save, trash, restore and permanent delete is written to the device first and synced to the server afterwards, without losing or silently overwriting an edit.

**Architecture:** The server gives each of a user's writes the next number in that user's sequence, inside a transaction that also checks the encryption key, and clients pull everything after the last number they saw. In the browser, RxDB stores the encrypted entries and replicates them through three oRPC procedures. The pages keep reading the decrypted in-memory cache, which is now filled from RxDB.

**Tech Stack:** RxDB 17.8.0 (Dexie storage, `replicateRxCollection`), rxjs 7.8.2, oRPC 1.17.4 event iterators, the MongoDB driver (transactions, Change Streams), Vitest, Playwright

**Spec:** `docs/superpowers/specs/2026-12-27-offline-sync-design.md`, section "2. Local-first sync", and [the ticket](https://app.clickup.com/t/wdu9v7f9xa), whose acceptance criteria apply in full

## Delivery

Two stacked PRs:

- **`sync-server`** (Tasks 1–4), off `orpc-migration`. Current clients keep working and nothing uses the new procedures yet.
- **`local-first-sync`** (Tasks 5–11), off `sync-server`. Everything in the browser. It can't be split further: local writes without the password, conflict and logout handling could lose edits.

Deploy the first before the second.

## Global Constraints

- RxDB is **17.8.0** and rxjs **7.8.2**, both exact versions. TypeScript stays at 5.2.2, Zod at 3.25.76.
- Never in RxDB, IndexedDB, a sync payload or a log: plaintext, or a password. Don't log a push's input.
- Never call RxDB's push `modifier` with a `null` result. RxDB records the skipped edit as synced, and it's lost (seen in the spike).
- Bytes in the `sync` procedures are base64 strings, dates are ISO strings, and ids are 24-character hex strings.
- Only `DELETED` maps to `_deleted`. A deleted entry has no ciphertext, IV or prompt, on the server or the device.
- Read environment variables only through `@repo/env`.
- New UI follows the notebook design: colour tokens only, `sheet`, `btn-primary` and `field` classes, `font-print` titles.
- `trpc-server` and `packages/common` imports need `.ts`, and types need `import type`.
- Leave the existing `.gitignore` edit out of every commit.

## Decisions

These settle what the spec left open. Numbers 1, 2, 3 and 8 change or add to it, so update the spec in Task 4 once the plan is approved.

1. **No migration to run.** Rather than a one-time backfill, `pull` numbers any of the user's entries that lack a number, or that older code has changed since. It also covers old pods during a deploy and a rollback. It finds them by comparing `iv` and `status` with the copies saved at the last numbering (`stampedIv`, `stampedStatus`).
2. **`contentId`**, a random id for each version of an entry's text. A password change re-encrypts every entry but keeps its `contentId`. Without it, every offline edit made before a password change would look like a conflict.
3. **`cryptoStore` gains a `keyring`** of keys by salt. Its `key` and `salt` stay as they are. Each entry records the salt of the key it was encrypted with, so an entry can be read before and after a password change.
4. **Native driver, not Prisma, for these writes.** With 12 simultaneous writes for one user, Prisma transactions failed with `P2034` 27 times and needed our own retries. The driver's `withTransaction` retries by itself and took 45 ms in place of 159 ms.
5. **The signal comes from a Change Stream** on `User.syncSeq`, one per server process. It fires after the commit and works with several replicas.
6. **Old clients** (tabs opened before the deploy) send no salt, so the server can't tell which key they used. They keep working until the user changes the password in a new client. From then on the server refuses their writes until they reload.
7. **A conflicting version stays on the device where it was written**, and isn't synced until the user chooses what to do with it. Logging out warns about these too.
8. **If the entry open in the editor changes elsewhere while it has unsaved typing**, the typing stays in the editor and is saved, and the *other* version is kept for review. The spec keeps the server's version in place, but here that would swap the text under the user's cursor.

## Review Focus

1. An entry is open and untouched when another device changes it, then the user types: the editor shows the new text first, so typing can't overwrite it unseen (Task 7).
2. The user logs out with unsynced edits, changes the password on another device, and logs back in: the edits need the *old* password, so the app asks for it (Task 9).
3. The reply to a push is lost, and the user edits the entry again before the retry: no conflict with their own earlier edit (Task 6).
4. The device's clock is wrong: an edit from "the future" doesn't stay at the top of the list forever (Task 2).
5. Two tabs are open and the one that isn't syncing is used to change the password (Task 8).

## Files

| File | Responsibility |
| --- | --- |
| `prisma/schema.prisma` | The new fields and index |
| `apps/trpc-server/src/sync/userWrite.ts` | One transaction per user write: sequence, salt check |
| `apps/trpc-server/src/sync/decidePush.ts` | What to do with one pushed entry (pure) |
| `apps/trpc-server/src/sync/stamp.ts` | Numbers entries that older code wrote |
| `apps/trpc-server/src/sync/{pull,push,changes,changePassword}.ts` | The `sync` procedures |
| `apps/trpc-server/src/sync/signals.ts` | The Change Stream and its listeners |
| `packages/common/sync/schemas.ts` | Zod schemas and types shared with the browser |
| `apps/web/src/services/sync/database.ts` | RxDB schemas; opens and removes an account's database |
| `apps/web/src/services/sync/conflicts.ts` | Compares and resolves versions (pure), and lists set-aside ones |
| `apps/web/src/services/sync/replication.ts` | Pull, push and signal, connected to RxDB |
| `apps/web/src/services/sync/entries.ts` | Local writes: save, trash, restore, delete |
| `apps/web/src/services/sync/status.ts` | What the status icon shows |
| `apps/web/src/services/sync/account.ts` | Starts and stops everything for the signed-in account |
| `apps/web/src/services/keyring.ts` | Keys by salt |

---

# PR 2a: `sync-server`

### Task 1: The sequence, and existing writers on it

**Files:**
- Modify: `prisma/schema.prisma`, `packages/env/index.ts`, `.env.example`, `package.json`, `vitest.config.mts`, `.github/workflows/test-run.yaml`
- Create: `vitest.mongo.config.mts`, `scripts/test-mongo.sh`, `apps/trpc-server/src/sync/{userWrite,stamp}.ts`, `apps/trpc-server/src/mongoTest.ts`
- Modify: `apps/trpc-server/src/journal/{createJournal,updateJournal,updateJournalStatus}.ts`, `apps/trpc-server/src/user/{updatePassword,setSalt}.ts`
- Test: `apps/trpc-server/src/sync/{userWrite,stamp}.mongo.test.ts`; the existing tests of the modified handlers become `*.mongo.test.ts`

**Interfaces:**
- Produces:
  - Prisma `Journal`: `version Int @default(0)`, `syncSeq Int?`, `contentId String?`, `stampedIv Bytes?`, `stampedStatus JournalStatus?`, `@@index([authorId, syncSeq])`. `User`: `syncSeq Int @default(0)`, `legacyWritesBlocked Boolean @default(false)`
  - `userWrite<T>(mongoClient, userId: string, key: { salt: string } | "legacy", write: (tx: UserTransaction) => Promise<T>): Promise<T>`
  - `interface UserTransaction { session: ClientSession; journals: Collection<JournalDocument>; users: Collection<UserDocument>; user: UserDocument; nextSeq(): number }`
  - `stamped(fields)`: adds `stampedIv` and `stampedStatus` to a write, so that every writer sets them the same way
  - `stampJournals(mongoClient, userId): Promise<void>`
  - `createMongoTest(): { mongoClient, createUser(fields?), insertJournal(authorId, fields?) }`, with a new database for each test file, dropped afterwards
  - `pnpm run test:mongo [vitest arguments]`

`pnpm run test` runs inside the Docker image build, where there is no MongoDB. So these tests are in a config of their own, `vitest.mongo.config.mts`, that only `test:mongo` uses. Exclude `*.mongo.test.ts` from the `trpc-server` project in `vitest.config.mts`, whose pattern would match them and whose setup file replaces the Prisma client. The script starts `mongo:8 --replSet rs0` as the container `jp-test-mongo` on `127.0.0.1:27028`, sets `TEST_MONGO_URI` (declared in `packages/env`, for tests only), runs the tests, and removes the container even if they fail. `test-run.yaml` runs it as a step before the e2e tests.

- [ ] **Step 1: Write the failing tests**

`userWrite.mongo.test.ts`:

```ts
it("numbers 20 simultaneous writes without gaps or repeats", async () => {
  await Promise.all(range(20).map(() => userWrite(mongoClient, user.id, key, insertOne)));
  expect((await allJournals()).map((j) => j.syncSeq).sort(byNumber)).toEqual(range(1, 21));
});
it("never shows a number before every lower one", /* read all journals in a loop during 20 writes;
  each read's syncSeqs equal 1..n */);
it("refuses a salt that isn't the user's current one", /* rejects with ORPCError CONFLICT,
  data { reason: "STALE_KEY" }; nothing written, syncSeq unchanged */);
it("lets a legacy writer through until legacyWritesBlocked is set", /* then UNAUTHORIZED */);
it("writes nothing when the callback throws");
```

`stamp.mongo.test.ts`:

```ts
it("numbers entries that have no number, oldest updatedAt first");
it("renumbers an entry whose iv changed since, with a new contentId and version + 1");
it("renumbers an entry whose status changed since, keeping its contentId");
it("leaves numbered entries alone", /* user's syncSeq unchanged by a second call */);
it("doesn't touch another user's entries");
```

In the existing handler tests, keep every case, and assert for each writer that `version` and `syncSeq` go up, `updateJournal` gives a new `contentId`, `updateJournalStatus` keeps it, and permanent deletion unsets `ciphertext`, `iv` and `promptId`. For `updatePassword`: every entry gets its own new `syncSeq` and keeps its `contentId`.

- [ ] **Step 2: Run them**

Run: `pnpm run test:mongo`
Expected: FAIL, `Cannot find module './userWrite.ts'`

- [ ] **Step 3: Implement**

`userWrite` runs in `withTransaction`. Its first operation is `findOneAndUpdate({ _id }, { $inc: { syncSeq: 1 } })` on the user: that takes the lock which puts one user's writes in order. `nextSeq()` counts on from the result, and the last number is saved with `$set` before the commit. Compare salts as bytes. A key of `"legacy"` skips the salt comparison, but handlers keep `authorizedProcedure`'s check from when the client connected. `setSalt` only sets a salt if there is none.

- [ ] **Step 4: Run all tests**

Run: `pnpm run test:mongo && pnpm run test && pnpm exec tsc --noEmit -p apps/trpc-server`
Expected: PASS

- [ ] **Step 5: Commit** — `Number each user's journal writes in commit order`

### Task 2: Pull and push

**Files:**
- Create: `packages/common/sync/schemas.ts`, `apps/trpc-server/src/sync/{decidePush,pull,push,index}.ts`
- Modify: `apps/trpc-server/src/router.ts`
- Test: `apps/trpc-server/src/sync/decidePush.test.ts`, `apps/trpc-server/src/sync/{pull,push}.mongo.test.ts`

**Interfaces:**
- Consumes: `userWrite`, `stamped`, `stampJournals`
- Produces, in `common/sync/schemas.ts`:
  - `SyncEntry = { id; contentId; status: JournalStatus; ciphertext: string | null; iv: string | null; salt: string; prompt: { id; text } | null; version: number; trashedAt: string | null; createdAt: string; updatedAt: string }`
  - `PushRow = { entry: SyncEntry; base: { contentId; status } | null }`. `base` is the version the device last knew the server had
- `sync.pull({ after: number, limit: number }) → { entries: SyncEntry[]; checkpoint: number; salt: string | null }`, `limit` at most 100
- `sync.push({ salt: string, rows: PushRow[] }) → { conflicts: SyncEntry[] }`, at most 20 rows
- `decidePush(current: { contentId; status } | null, row: PushRow): "insert" | "update" | "trashThenDelete" | "acknowledge" | "conflict"`

`decidePush`, first match wins:

| Current entry on the server | Pushed entry | Result |
| --- | --- | --- |
| none | any | `insert` |
| `DELETED` | `DELETED` | `acknowledge` |
| `DELETED` | anything else | `conflict` |
| same `contentId` and `status` as the pushed one | | `acknowledge` |
| differs from `base` | | `conflict` |
| `ACTIVE` | `DELETED` with `trashedAt` | `trashThenDelete` |
| `ACTIVE` | `DELETED` without `trashedAt` | `conflict` |
| matches `base` | any | `update` |

- [ ] **Step 1: Write the failing tests**

One `decidePush` test per table row, named after it. Then:

```ts
// pull
it("returns 250 entries with equal updatedAt in three pages, each exactly once");
it("returns an entry written between two pages, and ends with the user's syncSeq as checkpoint");
it("includes deleted entries, without ciphertext, iv or prompt");
it("numbers entries that older code wrote, then returns them");
it("never returns another user's entries");
// push
it("creates an entry with the id the client chose");
it("applies the same batch twice with one entry and no conflict", /* second push: version unchanged,
  syncSeq higher, so the client pulls it and sees that it's synced */);
it("returns the current entry as a conflict and leaves it unchanged");
it("two devices pushing different edits of one entry at once: one wins, the other gets a conflict");
it("trash and delete made offline take two versions, and clear the text");
it("refuses the whole batch with STALE_KEY when the salt is old", /* including creates */);
it("refuses an id that belongs to another user", /* NOT_FOUND, nothing written */);
it("limits a future updatedAt to the server's time");
```

- [ ] **Step 2: Run them** — `pnpm run test:mongo sync/pu && pnpm exec vitest run decidePush`. Expected: FAIL, modules not found

- [ ] **Step 3: Implement**

`pull` calls `stampJournals`, then reads the user and the entries in one snapshot transaction, so that `salt`, `checkpoint` and `entries` belong together. `checkpoint` is the last entry's `syncSeq` on a full page, and the user's `syncSeq` otherwise. `push` runs all rows in one `userWrite` with the client's salt. `acknowledge` only gives the entry a new `syncSeq`. Every entry goes out with the user's current salt.

- [ ] **Step 4: Run all tests** — as in Task 1. Expected: PASS

- [ ] **Step 5: Commit** — `Add procedures to pull and push journal entries`

### Task 3: The signal

**Files:**
- Create: `apps/trpc-server/src/sync/{signals,changes}.ts`
- Modify: `apps/trpc-server/src/sync/index.ts`, `apps/trpc-server/src/server.ts`
- Test: `apps/trpc-server/src/sync/changes.mongo.test.ts`

**Interfaces:**
- Produces: `sync.changes() → AsyncIterator<{ seq: number }>`; `createSignals(mongoClient): { subscribe(userId, listener: (seq: number) => void): () => void; close(): Promise<void> }`

The first event is sent as soon as the subscription is listening, so that a client which pulls on every event can't miss a write made while it was connecting. A later event replaces one that hasn't been sent yet.

- [ ] **Step 1: Write the failing tests**

```ts
it("sends an event straight away");
it("sends an event after a write commits, and none for a write that fails");
it("doesn't send one user's events to another");
it("stops listening when the client disconnects", /* listener count goes back to 0 */);
it("carries on after the Change Stream fails", /* close its cursor; after it reopens, every
  subscriber gets an event, because some may have been missed */);
```

- [ ] **Step 2: Run them** — `pnpm run test:mongo changes`. Expected: FAIL, module not found
- [ ] **Step 3: Implement.** One Change Stream on `User`, opened at the first subscription, matching updates whose `updateDescription.updatedFields.syncSeq` exists. Breaking out of an oRPC iterator, or losing the connection, ends the server's generator, so unsubscribe in `finally`.
- [ ] **Step 4: Run all tests.** Expected: PASS
- [ ] **Step 5: Commit** — `Tell clients when their entries change`

### Task 4: Changing the password, and docs

**Files:**
- Create: `apps/trpc-server/src/sync/changePassword.ts`
- Modify: `apps/trpc-server/src/sync/index.ts`, `CLAUDE.md`, `docs/openapi.md`, `docs/superpowers/specs/2026-12-27-offline-sync-design.md`
- Test: `apps/trpc-server/src/sync/changePassword.mongo.test.ts`

**Interfaces:**
- Produces: `sync.changePassword({ salt, newSalt, checkpoint: number, entries: { id, ciphertext, iv }[] }) → { checkpoint: number }`

- [ ] **Step 1: Write the failing tests**

```ts
it("replaces every entry's ciphertext, keeps its contentId and updatedAt, and numbers it again");
it("refuses with CONFLICT OUT_OF_DATE if anything was written after the checkpoint");
it("refuses if an entry that isn't deleted is missing", /* BAD_REQUEST; salt unchanged */);
it("a push with the old salt, sent at the same moment, either lands before and fails the change, or is refused",
  /* run 20 times with Promise.allSettled; no entry ends up with old-key ciphertext and the new salt */);
it("blocks legacy writers afterwards");
```

- [ ] **Step 2: Run them.** Expected: FAIL, module not found
- [ ] **Step 3: Implement** with `userWrite` and the old salt. Compare `checkpoint` with the user's `syncSeq` from before this transaction's increment. Set `legacyWritesBlocked`.
- [ ] **Step 4: Document** in `CLAUDE.md`: `pnpm run test:mongo`, the sequence and why every writer must use `userWrite`, `contentId`, and what to remove together with `/trpc` (the `journal` writers, `user.updatePassword`, `legacyWritesBlocked`).
- [ ] **Step 5: Run everything**

Run in parallel: `pnpm run test`, `pnpm run test:mongo`, `pnpm run lint`, `pnpm run build`. Then the e2e tests against the Docker test stack.
Expected: PASS, with no e2e test changed: today's client works on the new writers.

- [ ] **Step 6: Commit** — `Change the password without missing an entry saved meanwhile`

**Before relying on it:** the Change Stream needs the `changeStream` privilege, which MongoDB's `readWrite` role includes. The test stack signs in as root, so confirm it on `staging`.

---

# PR 2b: `local-first-sync`

### Task 5: Keys by salt

**Files:**
- Create: `apps/web/src/services/keyring.ts`
- Modify: `apps/web/src/services/crypto.ts`
- Test: `apps/web/src/services/keyring.test.ts`

**Interfaces:**
- Produces:
  - `currentSalt(): string | null` (base64)
  - `encryptEntry(plaintext): Promise<{ ciphertext: string; iv: string; salt: string; contentId: string }>`, with a new `contentId` each time
  - `decryptEntry(entry: { ciphertext; iv; salt }): Promise<string>`, using the key for that salt
  - `reencryptEntry(entry): Promise<{ ciphertext; iv; salt }>`, for the current key, without a new `contentId`
  - `hasKeyFor(salt): boolean`; `addPreviousPassword(password, salt, sample): Promise<boolean>`, false if `sample` doesn't decrypt
  - `adoptKeyFor(salt): Promise<boolean>`: makes that key the current one if the keyring in `cryptoStore` has it, for example because another tab added it
  - `dropUnusedKeys(saltsInUse: Set<string>): Promise<void>`, which never drops the current one

- [ ] **Step 1: Write the failing tests**

```ts
it("reads an entry from before and after a password change");
it("keeps the contentId when re-encrypting, and gives a new edit a new one");
it("starts with the key and salt that today's version stored");
it("adopts a key that another tab stored");
it("refuses a wrong previous password");
it("stores only non-extractable keys", /* every CryptoKey in the store has extractable === false */);
```

- [ ] **Step 2: Run them** — `pnpm exec vitest run keyring`. Expected: FAIL, module not found
- [ ] **Step 3: Implement.** `setKey` no longer opens `DecryptionError` when the salt differs from the server's: it calls `adoptKeyFor`, and if that returns false, opens `PasswordInput` and keeps the old key in the keyring.
- [ ] **Step 4: Run them.** Expected: PASS
- [ ] **Step 5: Commit** — `Keep earlier keys until nothing needs them`

### Task 6: The local database and replication

**Files:**
- Modify: `apps/web/package.json` (`rxdb`, `rxjs`; dev: `fake-indexeddb`), `pnpm-lock.yaml`
- Create: `apps/web/src/services/sync/{database,conflicts,replication}.ts`
- Test: `apps/web/src/services/sync/{conflicts,replication}.test.ts`

**Interfaces:**
- Consumes: `rpc.sync.*`, `reencryptEntry`, `currentSalt`
- Produces:
  - `LocalEntry = SyncEntry & { dirty: boolean }`. `dirty` means it has changes the server hasn't confirmed
  - `openDatabase(userId): Promise<JournalDatabase>`, named `journal-<userId>`, with the collections `entries: LocalEntry`, `setAside: { id; entryId; entry: LocalEntry; reason: "edited" | "deleted"; createdAt }` and `sent: { id }`. `removeDatabase(userId): Promise<void>`
  - `sameVersion(a, b, context): boolean`; `resolveConflict({ mine, server, base, alreadySent }): { entry: LocalEntry; setAside: LocalEntry | null }`
  - `startReplication(db, api: SyncApi, on: { staleKey(): void; error(err: unknown | null): void }): { resync(): void; firstPull: Promise<void>; stop(): Promise<void> }`. `SyncApi` is the shape of `rpc.sync`, so that tests can pass a fake one

`resolveConflict`, first match wins. "Mine" keeps the server's `version` and stays `dirty`:

| Server's version | Mine | Kept in place | Set aside |
| --- | --- | --- | --- |
| `DELETED` | text changed since `base` | server's | mine |
| `DELETED` | otherwise | server's | – |
| any | `DELETED` | mine | – |
| one this device already sent (`alreadySent`) | any | mine | – |
| any | only the status changed | server's text, my status | – |
| only the status changed | text changed | my text; my status if I changed it, else the server's | – |
| text changed | text changed | server's | mine |

`sameVersion` compares `contentId`, `status`, `iv` and `_deleted`. For the context `downstream-check-if-equal-1` it also compares `version` and `dirty`, which is what clears `dirty` once the server's copy comes back.

- [ ] **Step 1: Write the failing tests.** One `resolveConflict` test per table row. In `replication.test.ts`, with `fake-indexeddb` and an in-memory `SyncApi` that uses the real `decidePush`:

```ts
it("pulls 250 entries and marks them clean");
it("sends an offline edit when the connection returns, once, and marks it clean");
it("a lost reply, a restart and another edit cause no conflict and no second entry");
it("sets my version aside when both devices changed the text");
it("doesn't bring back an entry deleted elsewhere, and sets my edit of it aside");
it("stops and reports a stale key, and the edits are still there after a restart");
it("re-encrypts edits made with the old key as it sends them, without a conflict",
  /* also when the first reply is lost */);
it("ignores a pull that finishes after stop()");
it("stores no plaintext", /* write "secret words"; no value in any IndexedDB store contains it */);
```

- [ ] **Step 2: Run them** — `pnpm exec vitest run services/sync`. Expected: FAIL, modules not found
- [ ] **Step 3: Implement.** What the spike found:
  - Re-encrypt in the push **handler**. A `modifier` runs once per batch, so RxDB's retries would go on sending the old version.
  - Add each version to `sent` (`<id>:<contentId>:<status>`) before sending it, and remove an entry's rows once it's clean.
  - A failing push also holds back pulls, so on `STALE_KEY` stop the replication, call `on.staleKey`, and start again once there's a key. Do the same after storing a pull whose `salt` isn't the current one.
  - `count()` needs an index. Use `find()` to count `dirty` entries.
  - Import from `rxdb/plugins/core`, `rxdb/plugins/storage-dexie` and `rxdb/plugins/replication` only, and load `services/sync` with `import()` after sign-in: it's 97 KB gzipped.
  - The free Dexie storage prints an advert to the console once. It can't be turned off without a licence.
  - Pull on every event of `rpc.sync.changes()`, and subscribe again whenever it ends. Leave `waitForLeadership` on, so that only one tab syncs.
- [ ] **Step 4: Run them.** Expected: PASS
- [ ] **Step 5: Commit** — `Store encrypted entries on the device and sync them`

### Task 7: The app reads and writes locally

**Files:**
- Create: `apps/web/src/services/sync/{entries,status,account}.ts`, `apps/web/src/utils/objectId.ts`
- Modify: `apps/web/src/services/{journal,crypto,rpc,rpcConnection}.ts`, `apps/web/src/store/network.ts`, `apps/web/src/components/{QuillEditor,AppShell,OtherEntries}.tsx`, `apps/web/src/components/JournalGrid/useJournals.ts`, `apps/web/src/components/modals/DeleteEntryModal.tsx`, `apps/web/src/pages/_app.tsx`
- Test: `apps/web/src/services/sync/{entries,status}.test.ts`, `apps/web/src/services/{journal,rpcConnection}.test.ts`, `packages/e2e/tests/offline.spec.ts`

**Interfaces:**
- Produces:
  - `saveEntry({ id, plaintext, prompt, baseContentId }): Promise<{ contentId: string }>`. `baseContentId` is the version the editor started from, or `null` for a new entry. If the stored entry is another version, that one is set aside first
  - `trashEntry(id)`, `restoreEntry(id)`, `deleteEntryForever(id)`: the last throws unless the entry is `TRASHED`. Trashing sets `trashedAt` and restoring clears it
  - `createObjectId(): string`
  - `syncStatus({ unsynced: number, connected: boolean, failed: boolean }): "succeeded" | "pending" | "saved" | "failed"`
  - `startAccount(userId): Promise<void>`, `stopAccount(): Promise<void>`
  - `onConnectionChange(listener: (connected: boolean) => void): () => void` in `rpc.ts`

`syncStatus`: nothing unsynced is `succeeded`; otherwise not connected is `saved` ("Saved on this device"), a failed push is `failed` ("Couldn't sync"), and the rest is `pending` ("Syncing"). Each icon gets that text as its accessible label and tooltip. `succeeded` and `pending` keep their `data-test` names, because the e2e tests wait for them; `saved` gets `network-saved`.

The `"journal"` query keeps its name and shape, except that `ts` becomes `loaded: boolean`: true once the first full pull has finished on this device. It's filled from `entries` and then updated from the collection's changes, reusing `processJournal`, the search index and `reportDecryptionFailures`.

- [ ] **Step 1: Write the failing unit tests**

```ts
it("creates the entry with its final id, before any network call");
it("a slow first save can't create a second entry");
it("sets the stored version aside when it isn't the one the editor started from");
it("refuses to delete an entry that isn't in the trash");
it("deleting clears ciphertext, iv and prompt on the device");
it("reports each status", /* the four rules above */);
it("updates the search index and prompt filter when an entry changes, moves to the trash or is deleted");
it("ignores a change that arrives after stopAccount()");
it("counts as disconnected on `offline`, and opens a new socket on `online`", /* rpcConnection.test.ts */);
```

- [ ] **Step 2: Run them.** Expected: FAIL, modules not found
- [ ] **Step 3: Implement.**
  - The editor remembers the `contentId` it loaded. When the open entry's stored `contentId` changes and there's no unsaved typing, it loads the new text and keeps the cursor's position. A password change keeps the `contentId`, so it doesn't reload.
  - Autosave stays off for an entry that can't be decrypted.
  - Clear `journalStore` once `firstPull` resolves, and never before.
- [ ] **Step 4: Write the e2e tests** in `offline.spec.ts`, using `context.setOffline(true)` and two browser contexts as two devices:

```ts
test("an entry written offline survives navigation and closing the tab, and syncs once");
test("trash, restore and delete work offline");
test("a change on one device appears on the other without a reload");
test("an open, untouched entry shows another device's edit before the user types");
```

Playwright's offline mode blocks traffic but leaves an open WebSocket looking connected, as losing a phone signal can. So `onConnectionChange` also reports `false` on the browser's `offline` event, and on `online` the client replaces the socket instead of waiting for the old one to time out.

A page can't load offline until the next PR, so the restart test closes the page while offline and opens a new one online.

- [ ] **Step 5: Run** `pnpm run test`, and the e2e tests against the Docker test stack. Expected: PASS, including `autosave`, `journalGrid`, `search`, `main` and `undecryptable` unchanged. `auth.spec.ts` "a tab opened before a password change can't save" may fail until Task 8.
- [ ] **Step 6: Commit** — `Save journal entries on the device first`

### Task 8: Password changes

**Files:**
- Modify: `apps/web/src/services/crypto.ts`, `apps/web/src/services/sync/account.ts`, `apps/web/src/components/modals/{PasswordInput,DecryptionError}.tsx`
- Test: `apps/web/src/services/crypto.test.ts`, `packages/e2e/tests/{auth,passwordChange}.spec.ts`

**Interfaces:**
- Consumes: Tasks 4–7
- Produces: `changePassword(oldPassword, newPassword): Promise<void>`, as now; `unlockAgain(): Promise<void>`, called for a stale key

- [ ] **Step 1: Write the failing tests**

```ts
it("refuses while edits haven't synced", /* after 30 s: "Some entries haven't synced yet. Try again
  when you're connected." */);
it("starts again from a new pull when the server says OUT_OF_DATE, up to 3 times");
it("uses the new key even if the server's reply is lost");
it("re-encrypts versions that were set aside");
it("drops the old key only once no entry or set-aside version uses it");
```

E2e:

```ts
test("an edit made offline before the password changed elsewhere is kept, and readable afterwards");
test("changing the password in one of two open tabs works in either tab");
// auth.spec.ts, replacing "a tab opened before a password change can't save":
test("a tab opened before a password change saves with the new key");
```

- [ ] **Step 2: Run them.** Expected: FAIL
- [ ] **Step 3: Implement.** `changePassword` waits until nothing is `dirty`, pulls everything from the server straight into memory (so it doesn't matter which tab is syncing), re-encrypts it, stores the new key in the keyring, and only then calls `sync.changePassword`. `unlockAgain` calls `adoptKeyFor`, and if that returns false, `refreshSession()` and `PasswordInput`, then restarts the replication. As now, the change is refused if an entry can't be decrypted, because it couldn't be re-encrypted. Any tab calls `unlockAgain` when it sees `STALE_KEY` or an entry with a salt it has no key for. `DecryptionError` stops deleting unsynced edits: it removes the keys, and removes the database only if nothing in it is unsynced.
- [ ] **Step 4: Run all tests.** Expected: PASS
- [ ] **Step 5: Commit** — `Keep offline edits through a password change`

### Task 9: Logging out and switching accounts

**Files:**
- Modify: `apps/web/src/services/auth.ts`, `apps/web/src/services/sync/account.ts`, `apps/web/src/components/modals/ModalWrapper.tsx`
- Create: `apps/web/src/components/modals/{LogoutWarning,PreviousPassword}.tsx`
- Test: `apps/web/src/services/auth.test.ts`, `packages/e2e/tests/accountSwitch.spec.ts`

**Interfaces:**
- Produces: `logout({ force?: boolean }): Promise<void>`; `countUnsynced(): Promise<{ edits: number; setAside: number }>`; `setAsideLockedEdits(): Promise<void>`

- [ ] **Step 1: Write the failing tests**

```ts
it("logs out and removes the database when everything has synced");
it("opens the warning, and does nothing else, when edits haven't synced");
it("keeps the database and removes every key when the user logs out anyway");
```

E2e:

```ts
test("edits kept at logout sync after the same account logs in again");
test("another account on the same device never sees or sends them");
test("after the password changed elsewhere, the previous password recovers them");
test("switching accounts during a sync leaves no entry in the wrong account");
```

- [ ] **Step 2: Run them.** Expected: FAIL
- [ ] **Step 3: Implement.** `logout` stops the account first, and tells other tabs over a `BroadcastChannel`, which then reload. The warning says "3 entries haven't synced yet", with "Stay logged in" as the main button and "Log out anyway". At sign-in, before replication starts, if an unsynced entry's salt has no key, `PreviousPassword` asks for the password that was in use then. "Skip for now" calls `setAsideLockedEdits`: it copies the unsynced entries to `setAside`, still encrypted, then removes and refills `entries`. The review screen offers the same prompt again.
- [ ] **Step 4: Run all tests.** Expected: PASS
- [ ] **Step 5: Commit** — `Warn before logging out with unsynced entries`

### Task 10: Reviewing conflicts

**Files:**
- Create: `apps/web/src/components/modals/ReviewVersions.tsx`
- Modify: `apps/web/src/services/sync/conflicts.ts`, `apps/web/src/components/{AppShell,QuillEditor}.tsx`, `apps/web/src/components/modals/ModalWrapper.tsx`
- Test: `apps/web/src/services/sync/conflicts.test.ts`, `packages/e2e/tests/conflicts.spec.ts`

**Interfaces:**
- Produces: `useSetAside(): SetAsideVersion[]`; `useThisVersion(id)`, `saveAsNewEntry(id)`, `discardVersion(id)`

- [ ] **Step 1: Write the failing tests**

```ts
it("using my version saves it as a new edit, and sets nothing aside");
it("saving as a new entry keeps the prompt and gives it a new id");
it("offers only a new entry or discarding when the original was deleted");
```

E2e: `test("two devices edit one entry offline: both texts can be read, and either can be kept")`

- [ ] **Step 2: Run them.** Expected: FAIL
- [ ] **Step 3: Implement.** While any version is set aside, a line above the page says "1 entry has another version", with a "Review" button. The modal shows both texts, dated, one above the other on a phone, with "Use this version", "Save as a new entry" and "Discard". Discarding asks once more, because it can't be undone. It doesn't open by itself.
- [ ] **Step 4: Run all tests,** then look at it on a phone width and in dark mode. Expected: PASS
- [ ] **Step 5: Commit** — `Let the user choose between two versions of an entry`

### Task 11: Remove what's replaced, document, and check it all

**Files:**
- Modify: `apps/web/src/services/journal.ts`, `CLAUDE.md`, `README.md` if it describes saving
- Test: every suite

- [ ] **Step 1: Remove** the old `sync()` and the web app's calls to the `journal` writers and `user.updatePassword`. The server keeps them for old tabs. Keep `journalStore` only to clear it.
- [ ] **Step 2: Update `CLAUDE.md`:** rewrite "Client sync and search" and "Autosave", add the keyring to "End-to-end encryption", correct "A password change shuts out clients with the old key", and list the traps from Task 6 Step 3.
- [ ] **Step 3: Run in parallel** `pnpm run test`, `pnpm run test:mongo`, `pnpm run lint`, `pnpm run build`. Then all e2e tests against the Docker test stack. Expected: PASS
- [ ] **Step 4: Check the upgrade by hand,** as for the oRPC PR: with a tab from `sync-server`'s image open, start this branch's image on the same database. The old tab still saves, and a reload shows every entry. Then change the password in the new tab: the old one can no longer save.
- [ ] **Step 5: Check for plaintext:** write an entry with a marker word, then search the browser's IndexedDB, the WebSocket frames and the server's logs for it. Expected: no match
- [ ] **Step 6: Commit** — `Document local-first sync`
