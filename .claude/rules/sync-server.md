---
paths:
  - "apps/trpc-server/src/**"
  - "packages/common/sync/**"
  - "prisma/**"
  - "scripts/renumber-entries.mjs"
---

# The API server's `sync` router

For a client that keeps its entries on the device. `pull` returns the entries written after a checkpoint, `push` saves a device's changes or returns those that conflict, `changes` says when to pull, and `changePassword` replaces the salt, its key check and every entry's ciphertext at once. `getKeyCheck` and `addKeyCheck` are for checking a password (`encryption.md`).

- **Every write to a journal goes through `userWrite`**, and uses the `tx` that it's given. A write that skips it can be missed by other devices.
  - It's one transaction per user. Its first statement updates the user's row, which locks it until the transaction ends, so one user's writes run one after another. Never read the user before it: what was read could be outdated once the lock is there.
  - It checks the writer's salt, and hands out the numbers (`nextSeq`) that `pull` follows, in commit order. A number is only visible with all the lower ones.
  - Its default timeout of 30 seconds includes the wait for the user's other writes.
  - `renumber-entries.mjs` is the exception. It only runs while the app doesn't.
- **`contentId` names one version of an entry's text.** A change of status or a re-encryption keeps it, or an edit made offline before that would look like a conflict.
- **`push` names the entry it refuses** in the error's `data.id`, so that the client can set that one apart instead of retrying the batch for ever. Text over `MAX_CIPHERTEXT_BYTES` is `TOO_LARGE`. Input that fails validation is reported by its row's position instead.
- **`pull` reads in one snapshot** (`RepeatableRead`), so that the salt, the checkpoint and the entries belong together. A checkpoint past the user's last number is from before a restore, and gets everything.
- **A `changes` event carries no position**, only "pull from your own checkpoint". One is also sent when watching starts. `userWrite` sends a `pg_notify`, which Postgres delivers once the transaction is committed, and `signals.ts` listens with one connection of its own. So `DATABASE_URL` must not lead to a pooler that shares connections between transactions.
- **Connections use UTC** (`common/prisma/client.ts`). Prisma's adapter takes every time for UTC, whatever offset the server sends.
- Prisma gives and takes bytes as `Uint8Array`. Read base64 with `fromBase64` (`bytes.ts`).
- Never log the input of `push` or `changePassword`. Prisma's errors can contain a query's values, so don't send one to the client either.
- Concurrent writes, locks and signals are only tested by `pnpm run test:postgres`, so run that after changing a write.
