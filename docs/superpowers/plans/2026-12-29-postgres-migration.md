# Postgres Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run journaling.place on Postgres instead of MongoDB, with nothing lost and nothing different for users.

**Architecture:** The code for old tabs goes first, so that it isn't ported. Then the schema, the write paths, the signals and the rest of the app move to Prisma 7 on Postgres, each with its tests ported before its code. A script copies the data and compares both sides, and the switch happens in one short window.

**Tech Stack:** Postgres, Prisma 7.10.1 with `@prisma/adapter-pg`, `pg` 8, PGlite with `pglite-prisma-adapter` 0.7.2, TypeScript 5.9, Vitest, Playwright, Pulumi

**Spec:** `docs/superpowers/specs/2026-12-29-postgres-migration-design.md`, and [the ticket](https://app.clickup.com/t/wdu9v7fc8w)

## Before you start

⚠️ Not before PR 50 is live and has settled, and Prisma 6.19 is released (`2026-12-29-before-postgres.md`). By then the code may differ from what this plan was written against (`bdaf4e7`): check each task's files first, and correct the plan where it's out of date.

## Global Constraints

- Prisma **7.10.1**, not 8. TypeScript 5.9. One Postgres major version everywhere, set in Task 1.
- Ids are 24 lowercase hex characters as text, for new rows too. `Verification` ids are any text.
- Times are `timestamptz(3)`. `syncSeq`, `contentId`, `version`, `salt`, `keyCheck` and all times keep their values.
- `Journal.updatedAt` has no `@updatedAt`.
- Every write to a journal goes through `userWrite`. The server never logs ciphertext, salts, tokens, email addresses, or the input of `push` or `changePassword`.
- `MAX_CIPHERTEXT_BYTES` stays at `16 * 1024 * 1024 - 16 * 1024`. The `sync` procedures keep their inputs, replies and errors.
- Environment variables only through `@repo/env`: `DATABASE_URL` and `TEST_DATABASE_URL` replace `MONGO_URI` and `TEST_MONGO_URI`.
- Concurrency, locks and signals are tested on a real Postgres, never PGlite or a mock.
- Nothing runs against `staging`, `production` or a cluster, and nothing is pushed or deleted, without the user's go-ahead for that step.

## Review Focus

1. Two devices of one user save at once: both are saved, with different numbers in commit order (Task 4).
2. The signal connection dies without an error, as after a network fault: it's noticed, and every subscriber is told to pull (Task 5).
3. A password change on the largest journal takes longer than Prisma's 5 seconds: it finishes (Task 4).
4. A document breaks a constraint during the copy: the script stops and lists it by id, and never skips it (Task 8).
5. A device comes back after a restore from a Postgres backup: it gets every entry again (Task 7).

## Files

| File | Responsibility |
| --- | --- |
| `prisma/schema.prisma`, `prisma/migrations/`, `prisma.config.ts` | Tables, constraints, the trigger, how the CLI finds them |
| `packages/common/prisma/client.ts` | The one way to make a client, with its adapter |
| `packages/common/ids.ts` (new) | `createId`, for the server and the browser |
| `apps/trpc-server/src/sync/userWrite.ts` | The lock, the salt check, the numbers, the signal |
| `apps/trpc-server/src/sync/signals.ts` | `LISTEN` and reconnecting |
| `apps/trpc-server/src/postgresTest.ts` (replaces `mongoTest.ts`) | A migrated database for each test file |
| `scripts/test-postgres.sh`, `vitest.postgres.config.mts` | The tests that need a real Postgres |
| `scripts/migrate-to-postgres/` (new) | Copy and compare. Its own package, so that `mongodb` leaves the app |
| `scripts/renumber-entries.mjs` (new) | New numbers after a restore |
| `pulumi/postgres/` (new) | The database, its user, the nightly backup |

`mongo/`, `docs/old-clients.md`, `scripts/migrate-mongo.sh`, `scripts/test-mongo.sh`, `vitest.mongo.config.mts`, `packages/common/{mongo,prisma/mock.ts}`, `apps/web/src/lib/mongo.ts`, `apps/trpc-server/src/{legacyTrpc,mongoTest,sync/documents,sync/numbering,sync/stamp}.ts` are deleted by the task that replaces them. `pulumi/mongodb` stays until the old data is deleted.

---

### Task 1: Try PGlite (throwaway)

**Files:** only a scratch folder outside the repo, and a paragraph under "Versions" in the design.

- [ ] **Step 1:** With Prisma 7.10.1, the newest PGlite and `pglite-prisma-adapter` 0.7.2, apply a migration with a table, a `CHECK` and a trigger, then run a create, a `$transaction` that throws and must leave nothing, a `Bytes` round trip, and a violated `CHECK`.
- [ ] **Step 2:** Measure migrating one database and giving 100 tests a `clone()` each. Fast enough is under 100 ms per test on the Pi.
- [ ] **Step 3:** Write into the design: works or not, the times, and the Postgres major version of that PGlite. Production, Compose and CI use that version if its images exist for arm64; otherwise the newest stable one. **If PGlite fails,** all tests of Tasks 3 to 6 run in `test:postgres`, and nothing else changes.
- [ ] **Step 4:** Commit the design as "Record how PGlite does with Prisma 7".

---

### Task 2: Remove the code for old tabs (still on MongoDB)

**Files:** what `docs/old-clients.md` names under steps 1 and 3, with its tests.

**Interfaces:**
- Produces: `userWrite<T>(mongoClient, userId, salt: string, write)`, without `WriterKey`. `appRouter.journal` has only `getTestJournals`, and `appRouter.user` only `setSalt` and `updateNotifications`.

⚠️ This commit must never be deployed on MongoDB by itself: entries without a number would disappear. It's only the base of the next tasks.

- [ ] **Step 1: Change the tests first.** Delete those of the removed procedures and of the numbering. Add to `createServer.test.ts`: `it("refuses a connection to /trpc", …)`, which expects the socket to close without opening.
- [ ] **Step 2: Run it** and see it fail, then remove the code, `/trpc` in `caddy/Caddyfile`, and `@trpc/server` and `@trpc/client`. `setSalt` requires `keyCheck`.
- [ ] **Step 3: Check.** `pnpm run test`, `pnpm run test:mongo`, lint, `tsc`. `git grep -nE "legacySalt|legacyWritesBlocked|stamped|numberEntries|@trpc"` finds nothing outside `docs/` and `prisma/schema.prisma`.
- [ ] **Step 4: Commit** as "Remove what was only there for old tabs".

---

### Task 3: Schema, client and test databases

The apps don't compile from here until the end of Task 6, because Prisma 7 can't read MongoDB. Each task checks its own files and tests.

**Files:**
- Create: `prisma/migrations/`, `prisma.config.ts`, `packages/common/ids.ts`, `apps/trpc-server/src/postgresTest.ts`, `scripts/test-postgres.sh`, `vitest.postgres.config.mts`
- Modify: `prisma/schema.prisma`, `packages/common/prisma/client.ts`, `packages/env/index.ts`, `package.json`, `vitest.config.mts`
- Test: `packages/common/prisma/schema.test.ts`, `packages/common/ids.test.ts`, `packages/env/index.test.ts`

**Interfaces:**
- Produces:
  - `createPrismaClient({ url }: { url: string }): PrismaClient` and `prisma`, both from `common/prisma/client.ts`. The generated client is git-ignored, and all types come from it.
  - `createId(): string`, 24 lowercase hex characters, the time first. It replaces `createObjectId` in the web app.
  - `createPostgresTest(): { prisma, url, createUser(fields?), insertJournal(authorId, fields?), createClient(user, afterAuthorize?) }`, on `TEST_DATABASE_URL`, with a database of its own that is dropped afterwards.
  - `createPgliteTest()`, with the same shape except `url`.
  - `User.keyCheckCiphertext` and `User.keyCheckIv`, `Bytes?`. `TestSignInLink { email String @id, url String }`.

- [ ] **Step 1: Write the failing tests** in `schema.test.ts`, on a migrated PGlite. Each writes one row and expects the write to fail:

```ts
it.each([
  ["an id that isn't 24 lowercase hex characters", …],   // "ABC", and 24 uppercase ones
  ["an entry without a syncSeq", …],
  ["two entries of one author with the same syncSeq", …],
  ["an entry without a contentId", …],
  ["a ciphertext without an iv, and an iv without a ciphertext", …],
  ["a keyCheckCiphertext without a keyCheckIv", …],
  ["a keyCheck without a salt", …],
  ["a new salt with the old keyCheck left in place", …], // the trigger
  ["deleting a user who has entries", …],
])("refuses %s", …);
it("allows a new salt with a new keyCheck, or with none", …);
it("keeps the entries of a deleted prompt, without a prompt", …);
it("deletes a user's sessions with the user", …);
it("leaves updatedAt alone when only an entry's syncSeq changes", …);
it("keeps milliseconds", …);
```

- [ ] **Step 2: Run them** and see them fail for want of a schema.
- [ ] **Step 3: Implement.** Write the models as in the design, generate the first migration with `prisma migrate dev --create-only`, and add the `CHECK`s and the trigger to its SQL by hand, because Prisma's schema can't express them.
- [ ] **Step 4: The real Postgres.** Port `scripts/test-mongo.sh`: container `jp-test-postgres`, port 127.0.0.1:25432, data in memory, removed on exit, and left alone if the name is taken. `postgresTest.ts` migrates one template database and creates each test's from it.
- [ ] **Step 5: Run** the three test files and `pnpm run test:postgres`, with one test that `createPostgresTest` gives two files separate databases. Expected: all pass.
- [ ] **Step 6: Commit** as "Describe the database for Postgres".

---

### Task 4: Reading and writing entries

**Files:**
- Modify: `apps/trpc-server/src/sync/{userWrite,push,pull,toSyncEntries,changePassword,keyCheck}.ts`, `src/user/{setSalt,updateNotifications}.ts`, `src/journal/getTestJournals.ts`, `src/{context,index,session,testClient}.ts`, `packages/common/sync/schemas.ts` (the comment)
- Test: rename each `*.mongo.test.ts` to `*.postgres.test.ts` if it needs two connections, or to `*.test.ts` on PGlite if not

**Interfaces:**
- Consumes: Task 3.
- Produces:

```ts
interface UserTransaction {
  tx: Prisma.TransactionClient;
  /** As it was before this transaction. */
  user: User;
  nextSeq(): number;
}
function userWrite<T>(options: {
  prisma: PrismaClient;
  userId: string;
  /** Of the writer's key, in base64. */
  salt: string;
  /** In ms. Prisma's own is 5 seconds. */
  timeout?: number;
  write: (transaction: UserTransaction) => Promise<T>;
}): Promise<T>;
/** What pg_notify gets, with the user's id as payload. */
const ENTRIES_CHANGED = "entries_changed";
```

- [ ] **Step 1: Port the tests** of `userWrite`, `push`, `pull`, `changePassword`, `keyCheck`, `setSalt` and `updateNotifications` with the same names and expectations. A test may only go if what it's about is gone. Add:

```ts
// userWrite.postgres.test.ts
it("makes a second writer wait, and then sees what the first one wrote", …);
it("sends no signal for a write that is rolled back", …);
it("lets two users write at the same time", …);      // one holds its transaction open, the other finishes
// changePassword.postgres.test.ts
it("changes a journal of 75 MiB within its limit", …); // the largest that the web app can send
// updateNotifications.test.ts
it("doesn't add a topic twice", …);
```

- [ ] **Step 2: Run them** and see them fail.
- [ ] **Step 3: Implement** as in the design's "API server". `userWrite` starts with one `UPDATE … SET "syncSeq" = "syncSeq" + 1 … RETURNING *`, never a `SELECT` followed by an `UPDATE`. `pull` uses `isolationLevel: "RepeatableRead"`. `changePassword` writes in batches and passes a `timeout` of at least three times what Step 1's large journal took.
- [ ] **Step 4: Run** `pnpm run test:postgres` ten times in a row, and `pnpm run test`. Expected: every run passes.
- [ ] **Step 5: Check that the lock is what makes them pass.** Replace the first statement with a plain `SELECT`, see "numbers 20 simultaneous writes without gaps or repeats" fail, and put it back.
- [ ] **Step 6: Commit** as "Read and write entries in Postgres".

---

### Task 5: Signals

**Files:**
- Modify: `apps/trpc-server/src/sync/signals.ts`, `src/context.ts`
- Test: `apps/trpc-server/src/sync/changes.postgres.test.ts`

**Interfaces:**
- Consumes: `ENTRIES_CHANGED`.
- Produces: `createSignals({ url, wait?, checkInterval? }): Signals`. `Signals` keeps `subscribe(userId, listener)` and `close()`. `checkInterval` is 30 seconds, and a check that takes longer than 10 seconds counts as a lost connection.

- [ ] **Step 1: Port `changes.mongo.test.ts`**, and add:

```ts
it("reconnects when the server ends the connection, and tells every subscriber", …); // pg_terminate_backend
it("notices a connection that hangs without an error, and reconnects", …);           // a TCP proxy that stops forwarding
it("doesn't stop the server when the connection fails while idle", …);
```

- [ ] **Step 2: Run them** and see them fail.
- [ ] **Step 3: Implement** with one `pg` `Client`, not a pool. Waiting between attempts stays as it is: 100 ms, doubling to 30 seconds, and back to 100 ms only once a check or a signal has arrived.
- [ ] **Step 4: Run** `pnpm run test:postgres`. Expected: all pass.
- [ ] **Step 5: Commit** as "Get told of changes by Postgres".

---

### Task 6: Web app, sign-in and email

**Files:**
- Modify: `packages/common/auth/options.ts`, `apps/web/src/auth/{auth,sendMagicLink,toSessionUser}.ts`, `apps/web/src/lib/prisma.ts`, `apps/web/src/pages/{settings.tsx,api/prompt.ts,api/email/unsubscribe.ts}`, `apps/web/src/services/entryEditing.ts`, `apps/mailer/prompt-of-the-day.ts`, `scripts/seed.mjs`
- Test: `apps/web/src/auth/signIn.test.ts` (new), `apps/web/src/pages/api/email/unsubscribe.test.ts` (new), both on PGlite

**Interfaces:**
- Consumes: `prisma`, `createId`, `TestSignInLink`.
- Produces: every user, session and account that Better Auth creates has an id from `createId`.

- [ ] **Step 1: Write the failing tests:**

```ts
it("signs a new user in with a link, with ids in our format", …);
it("signs in a user from before, whose emailVerified is false", …);
it("accepts a session that was created before the move", …);  // a row inserted as the copy writes it
it("unsubscribes, and says so if they already were", …);
it("resubscribes twice without a second topic", …);
```

- [ ] **Step 2: Run them,** see them fail, and implement. `emailVerified` no longer needs a mapping in `sharedAuthOptions`.
- [ ] **Step 3: Check everything.** `pnpm run test`, `pnpm run test:postgres`, lint and `tsc` in every workspace: all pass. From here the apps compile again. `git grep -nil mongo -- apps packages` lists only `packages/e2e`.
- [ ] **Step 4: Commit** as "Sign in and send email with Postgres".

---

### Task 7: Docker, CI, infrastructure and docs

**Files:**
- Modify: `docker-compose*.yml`, `Dockerfile`, `Dockerfile.dev`, `scripts/{start,start-dev,copy-build-output}.sh`, `apps/trpc-server/build.ts`, `.env.example`, `.github/workflows/*`, `packages/e2e/**`, `pulumi/app/{stack.ts,set-config.mjs}`, `pulumi/README.md`, `CLAUDE.md`, `.claude/rules/{sync-server,accounts,encryption}.md`, `README.md`
- Create: `pulumi/postgres/`, `scripts/renumber-entries.mjs`
- Test: `scripts/renumber-entries.postgres.test.ts`, the browser tests

**Interfaces:**
- Produces: `packages/e2e/utils/database.ts` with what the tests now do through `mongoClient`. `renumberEntries({ prisma, raiseBy }: { prisma: PrismaClient; raiseBy: number }): Promise<void>`.

- [ ] **Step 1: The stacks.** Compose service `jpdb` becomes Postgres, with new volume names, so that nobody's MongoDB data is touched. `start.sh` runs `prisma migrate deploy` and then the seed. `PRISMA_QUERY_ENGINE_LIBRARY` and the copying of query engines go.
- [ ] **Step 2: The browser tests.** Port `global-setup.ts` and the tests that read the database. No assertion about the app changes. Run them all. Expected: all pass, as many as before.
- [ ] **Step 3: After a restore.** Write the failing test, then the script:

```ts
it("gives every entry a new number, above any old one, in the old order", …);
it("makes a device with a checkpoint from before the restore pull everything", …);
```

- [ ] **Step 4: `pulumi/postgres`.** One StatefulSet with its own volume; the app's user owns its database and isn't a superuser; a nightly CronJob runs `pg_dump` to S3, encrypted, and keeps 30 days. Check with `pulumi preview` only.
- [ ] **Step 5: Restore a dump** from the Docker stack into an empty Postgres, run `renumber-entries`, and open a journal in the browser. Write the steps into `pulumi/README.md` in place of "After restoring a backup of the database".
- [ ] **Step 6: Docs and CI.** `test-run.yaml` runs `test:postgres` where it ran `test:mongo`. `git grep -il mongo` lists only `docs/superpowers`, `pulumi/mongodb`, and the migration script once it exists.
- [ ] **Step 7: Commit** in two parts: "Run and test the app on Postgres" and "Add a Postgres stack with nightly backups".

---

### Task 8: Copy and compare

**Files:**
- Create: `scripts/migrate-to-postgres/{package.json,index.ts,copy.ts,compare.ts,findProblems.ts}`
- Test: `scripts/migrate-to-postgres/migrate.test.ts`, run by its own script against a MongoDB and a Postgres in Docker

**Interfaces:**
- Produces: `findProblems`, `copy` and `compare`, each taking `{ mongo: Db, prisma: PrismaClient }`. The first and last return `{ table: string; id: string; reason: string }[]`. The command runs them in that order, exits with 1 if a list isn't empty, and prints counts, ids, reasons and times only.

- [ ] **Step 1: Write the failing tests:**

```ts
it("copies every kind of document unchanged", …);         // all fields, bytes, milliseconds, a missing optional field as null
it("finds nothing to compare after a good copy", …);
it("finds each kind of difference", …);                   // one changed byte, status, syncSeq, time, a missing and an extra row
it("stops before copying if an entry's user is gone, and names it", …);
it("stops at an entry without a syncSeq", …);             // stampJournals didn't run
it("refuses a Postgres that has users", …);
it("copies an entry of the largest size", …);
it("prints no ciphertext, salt, token or email address", …);
```

- [ ] **Step 2: Run them,** see them fail, and implement. Read one entry at a time or in batches limited by bytes, not by count, because each can have 16 MiB. `compare` reads both databases again.
- [ ] **Step 3: Test the whole way** on the Docker stacks: fill the MongoDB version through the browser tests, keep a browser profile with an unsent edit, run `stampJournals` for all users, copy, start the Postgres version on the same address, and open that profile. Expected: still signed in, the same password opens the journal, the edit arrives, nothing is set aside.
- [ ] **Step 4: Commit** as "Add the script that moves the data".

---

### Task 9: Rehearse and switch

Each step here needs the user's go-ahead when it's reached, and the user runs what touches a cluster.

- [ ] **Step 1: Write the runbook** in `pulumi/README.md` from the design's "The switch": exact commands, who runs them, how long each took in the rehearsal, and what to check.
- [ ] **Step 2: Rehearse** on a copy of production's data. Decide with the user about every document that `findProblems` lists, and write the decisions into the script with a test each.
- [ ] **Step 3: Rehearse on `staging`,** following the runbook to the letter, including going back once.
- [ ] **Step 4: Look at the count of old tabs,** and agree on the window.
- [ ] **Step 5: Switch,** and open the site only if the comparison finds no difference and the checks pass.
- [ ] **Step 6: After 30 days,** and with an explicit go-ahead: check that nothing else uses the MongoDB, then retire it, its backup and `pulumi/mongodb`.
