---
paths:
  - "apps/trpc-server/src/**"
  - "packages/common/sync/**"
  - "prisma/schema.prisma"
---

# The API server's `sync` router

For a client that keeps its entries on the device. `pull` returns the entries written after a checkpoint, `push` saves a device's changes or returns those that conflict, `changes` says when to pull, and `changePassword` replaces the salt, its key check and every entry's ciphertext at once. `getKeyCheck` and `addKeyCheck` are for checking a password (`encryption.md`). Tabs with an older version of the app write with `journal` (`docs/old-clients.md`).

- **Every write to a journal goes through `userWrite` and `stamped`**, with the MongoDB driver and not Prisma. A write that skips them can be missed by other devices.
  - `userWrite` is one transaction per user. It checks the writer's salt, numbers the entries that older code wrote, and hands out the numbers (`nextSeq`) that `pull` follows, in commit order.
  - `stamped` adds what the entry looked like when it was numbered, and the time.
  - `inUserSequence` skips the check and the numbering, and is only for `stampJournals`. With it, another write could hide an older client's change of text, which would then be silently overwritten.
  - The one exception is `push` acknowledging an entry that it already has, which sets only `syncSeq`.
- Entries without a number, or whose IV or status changed since they got one, were written by older code. `userWrite` and `pull` number them, so there's no migration to run.
- **`contentId` names one version of an entry's text.** A change of status or a re-encryption keeps it, or an edit made offline before that would look like a conflict.
- **`push` names the entry it refuses** in the error's `data.id`, so that the client can set that one apart instead of retrying the batch for ever. Text over `MAX_CIPHERTEXT_BYTES` is `TOO_LARGE`, because MongoDB can't hold it. Input that fails validation is reported by its row's position instead.
- **A `changes` event carries no position**, only "pull from your own checkpoint". One is also sent when watching starts. It comes from a Change Stream on `User.syncSeq`, so the database user needs the `changeStream` privilege, which `readWrite` includes.
- Never log the input of `push` or `changePassword`.
- **The driver's documents have their types in `sync/documents.ts`**, derived from `prisma/schema.prisma`. A new model, relation id or field with a default has to be named there. Use them for every `.collection<…>()`.
- The transactions, concurrent writes and Change Streams are only tested by `pnpm run test:mongo`, so run that after changing a write.
