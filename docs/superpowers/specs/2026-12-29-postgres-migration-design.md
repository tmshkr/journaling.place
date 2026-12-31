# Moving from MongoDB to Postgres

Ticket: [Migrate journaling.place from MongoDB to Postgres](https://app.clickup.com/t/wdu9v7fc8w).
Its scope and acceptance criteria apply; this document records the decisions on top of them, and
the one place where it departs from them (the order of the releases). Approved on 2026-12-29.

## Why

The data is relational, and Postgres can enforce what the code now has to check: required fields,
references and which fields belong together. Schema changes become real migrations. The API server
stops using a second database client beside Prisma, and there's no replica set to run only for
transactions.

Users get nothing visible from this. So it must cost them nothing either, and it doesn't hold up
other work.

## Goals

- Every entry, account, prompt and session is there afterwards, unchanged. Nobody is signed out, asked
  for a new password, or shown a false conflict.
- A device that was offline during the switch, with unsent edits, syncs as if nothing had happened.
- No code, config or workflow uses MongoDB any more.

**Not goals:** new features, changes to the sync protocol or the encryption, offline opening, a newer
Next.js, Prisma 8, renaming `trpc-server`.

**It has failed if** an entry is lost or can't be decrypted, or if a difference between the two
databases is noticed only after writes were allowed on Postgres.

## The order of the releases

1. **Prisma 5 → 6.19, on MongoDB.** A pull request of its own, on top of PR 50. Released by itself.
2. **Count old tabs.** The API server logs one line when a connection first calls `/trpc`, a `journal`
   writer, `journal.getJournals` or `user.updatePassword`: the date and which one, with no user id or
   address. Also a small pull request of its own.
3. **PR 50 is live and has settled.**
4. **Build and rehearse the Postgres version**, without the code for old tabs.
5. **The switch.**

### Approaches

- **Remove the old-tab code first** (the ticket, and `docs/old-clients.md`). Three deployments on
  MongoDB, then the move. Each step is small, but the second needs a script that numbers every user's
  entries, and a rollback in between means doing it again.
- **Do it at the switch (chosen).** With all writes stopped, the existing `stampJournals` numbers the
  last entries on MongoDB, and the Postgres version starts without that code. It saves two or three
  releases, and nothing can write an unnumbered entry in between. The cost: a tab from before
  local-first sync stops saving at the switch, and what is typed in it afterwards is lost unless the
  user copies it before reloading. The other order has the same cost, earlier. Step 2 says how many
  such tabs there are.
- **Write to both databases for a while.** No maintenance window, but two sources of truth for
  `syncSeq`, whose order is what keeps devices from missing entries. Not worth it for a short window.

## Versions

| | Now | At the switch |
| --- | --- | --- |
| Prisma | 5 | 7.10, with `@prisma/adapter-pg`. Not 8: `pglite-prisma-adapter` was last released before it |
| TypeScript | 5.2 | 5.9, which `pulumi/` already uses |
| Postgres | – | One major version for production, Compose, CI and, if possible, PGlite |

**First, try PGlite** with Prisma 7.10 and the real migrations. The community adapter was built for 7.2
and hasn't been released since January 2026. If it fails, or cloning a migrated database for each
test is too slow, all query tests run on the Docker Postgres, and everything else here stays the same.

**Tried on 2026-12-30: it works, and the version is Postgres 19.** Prisma 7.10.1, PGlite 0.6.4
(Postgres 19.0) and `pglite-prisma-adapter` 0.7.2 kept bytes and milliseconds, refused rows that break
a `CHECK`, a trigger or a reference, and rolled back a transaction that threw. The official
`postgres:19` images exist for arm64 too. On the Raspberry Pi:

| | Time |
| --- | --- |
| Start and migrate | 4.5 s |
| A `clone()` for each test | 300 ms, too slow |
| Emptying the tables between tests | 8 ms |
| Writing, then reading an entry of the largest size | 8.4 s, 2.9 s |

So each test file gets one database, loaded from one that was migrated once per run, and empties it
between its tests. Tests with entries of the largest size run on the Docker Postgres.

## Schema

- **Ids stay 24-character lowercase hex, as text**, for existing and new rows alike. Devices make entry
  ids in this format and `common/sync/schemas.ts` checks it, so a second format would only add cases.
  The server makes its own with one shared function, which replaces `createObjectId`, and Better Auth
  gets it as `generateId`. A `CHECK` holds the format, except on `Verification`, whose ids are any text.
- **Times are `timestamptz(3)`**, which holds MongoDB's milliseconds exactly.
- **`syncSeq` and `contentId` are required, and (`authorId`, `syncSeq`) is unique.** A mistake in the
  numbering then fails the write instead of hiding an entry from devices.
- **`Journal.updatedAt` isn't `@updatedAt`.** It's the device's time of the edit. Prisma would set it
  on every update, also when `push` only acknowledges an entry.
- **`ciphertext` and `iv` are set together or not at all** (`CHECK`).
- **`keyCheck` becomes two columns of `User`**, `keyCheckCiphertext` and `keyCheckIv`, set together and
  only with a `salt` (`CHECK`). A trigger refuses an update that changes the salt and leaves the old
  check in place: that locks people out, and a `CHECK` can't see the old row.
- **References:** an entry's author can't be deleted while it has entries. A prompt that is deleted
  leaves its entries with none. Sessions and accounts go with their user. The first two are what the
  code assumes today.
- **Dropped:** `VerificationToken`, NextAuth's `emailVerified`, `legacyWritesBlocked`, `stampedIv`,
  `stampedStatus` and `writtenAt`. Better Auth's `isEmailVerified` becomes `emailVerified`, false if
  it's missing.
- **`TestSignInLink`** (address, link) replaces the `testing` collection. It's empty unless
  `TEST_USER_EMAIL` is set.

`scripts/start.sh` runs `prisma migrate deploy` instead of `db push`. It takes a lock, so two pods can
start at once. As with `db push`, a migration has to work with the previous version of the app too.

## API server

**`userWrite`** stays the only way to write a journal, now with Prisma's interactive transactions:

1. Its first statement is `UPDATE "User" SET "syncSeq" = "syncSeq" + 1 … RETURNING`. This locks the
   user's row until the transaction ends, so the user's writes run one after another and `syncSeq` is
   handed out in commit order. A second writer waits, where MongoDB made it fail and retry.
2. It checks the writer's salt against that row, and runs `write`.
3. It stores the last number and calls `pg_notify` with the user's id. Postgres sends that only if
   the transaction commits.

- Plain `READ COMMITTED` is enough for writers, because everything they decide on belongs to the locked
  user. The two exceptions, `setSalt` and `addKeyCheck`, stay single conditional updates.
- `pull` reads the user, the entries and the prompts in one `REPEATABLE READ` transaction, so that they
  belong together.
- Prisma ends an interactive transaction after 5 seconds. `changePassword` gets a limit of its own, from
  measurements with a journal at the size limit, and writes the entries in batches.
- `MAX_CIPHERTEXT_BYTES` stays as it is. Postgres could hold more, but devices have the same limit
  built in and a reply is one string in Node. Only the comment about MongoDB changes.
- Prisma has returned bytes as `Uint8Array` since version 6. What is sent mustn't change with that.

**Signals:** `sync/signals.ts` keeps its interface. One connection of its own, outside Prisma's pool,
runs `LISTEN`. When it opens, and after each reconnect, every subscriber gets a signal, because one may
have been missed. A regular query on it notices a connection that died silently. It must connect to
Postgres directly, not through a pooler in transaction mode.

## Web app and email

- Better Auth's Prisma adapter with `provider: "postgresql"`.
- The unsubscribe page, `updateNotifications`, the seed script and the prompt queries use Prisma. Adding
  a topic mustn't add it twice, which `$addToSet` took care of.
- `packages/env`: `DATABASE_URL` replaces `MONGO_URI`, and `TEST_DATABASE_URL` replaces
  `TEST_MONGO_URI`. Prisma 7 has no query engine library, so `PRISMA_QUERY_ENGINE_LIBRARY` goes.

## Tests

As in the ticket. The tests that need MongoDB are ported before the code they test:

| What | Where |
| --- | --- |
| Queries, constraints, migrations, one transaction | PGlite, in `pnpm run test` |
| Concurrent writes, locks, `syncSeq` order, password change against push, signals | Postgres in Docker, `pnpm run test:postgres` |
| Errors that are hard to cause | Prisma stubbed in the test itself |
| The app | Playwright on the Docker test stack |

The in-memory fake in `common/prisma/mock.ts` goes. CI runs `test:postgres` wherever it runs
`test:mongo` now.

## Infrastructure

- `pulumi/postgres`: one Postgres with its own volume, and a user for the app that isn't a superuser.
  Not shared with Odoo.
- A nightly `pg_dump` to S3, encrypted at rest, with 30 days kept. The restore is tested before the
  switch, and `pulumi/README.md` says how to do it.
- **After a restore, every entry needs a new number**, higher than any that a device has. Today that is
  done by removing the numbers and letting the server number the entries again. That code is gone by
  then, so a script raises each user's `syncSeq` and renumbers their entries in the old order.

## The copy

`scripts/migrate-to-postgres` reads with the MongoDB driver, writes with `COPY` or batched inserts, and
can be repeated: it starts from an empty Postgres and refuses one that has users.

- **Copied unchanged:** ids, `syncSeq`, `contentId`, `version`, `salt`, `keyCheck`, ciphertexts, IVs,
  statuses, times, sessions and pending sign-in links.
- **Then compared:** row counts, and for each row a hash of every copied field. It reads both databases
  again for this, rather than trust what it wrote.
- **What breaks a constraint is listed and stops the script**, by id and reason, such as an entry whose
  user is gone. What to do with each kind is decided after the rehearsal, and written into the script.
  Nothing is dropped silently.
- **It never logs** ciphertext, salts, tokens or email addresses.

## The switch

Rehearsed first on a copy of production's data, then on `staging`. The rehearsal says how long it takes.

1. Announce the window. Back up MongoDB.
2. Suspend the prompt-of-the-day job and scale the app to zero. A rolling update isn't enough: old and
   new pods would write to different databases. Tabs that are open keep saving on the device; the site
   can't be opened meanwhile.
3. Number the last entries: `stampJournals` for every user, then the check in `docs/old-clients.md`,
   which has to find nothing. From here on MongoDB is only read.
4. Copy and compare.
5. Start the Postgres version where only we can reach it, and check: an existing session is still signed
   in, a journal opens with its password, `pull` from an old checkpoint returns nothing twice, and the
   browser tests pass with the test account.
6. **The decision.** If the comparison found no difference and step 5 passed, open the site.

**Before step 6, going back** means starting the last MongoDB version again. The numbering in step 3 is
what that version does by itself. **After it**, new entries are only in Postgres, so problems are fixed
forward. MongoDB's data and the last backup are kept for 30 days, and are then deleted only with an
explicit go-ahead.

## Left to the builder

The names of the constraints and the trigger, batch sizes, how the script is split into files, the pool
size, and whether PGlite databases are cloned per test or per file.

## Calls made here beyond the ticket

Approved with the design: one id format for new rows too, the trigger on `salt`, 30 days for backups and
for the old data, no maintenance page, and `TestSignInLink` as a table in every environment.
