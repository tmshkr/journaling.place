# Before Postgres: Prisma 6.19 and Counting Old Tabs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Release what the move to Postgres needs beforehand, still on MongoDB: Prisma 6.19, and a log line that shows whether tabs with the old code are still in use.

**Architecture:** Two pull requests that don't depend on each other, both on top of `local-first-sync` (PR 50), because the code they change is only there. Neither changes what users see or what is stored.

**Tech Stack:** Prisma 6.19.3, TypeScript 5.2.2, MongoDB 8, oRPC 1.17.4, Vitest, Playwright

**Spec:** `docs/superpowers/specs/2026-12-29-postgres-migration-design.md`, "The order of the releases", steps 1 and 2

## Global Constraints

- `prisma` and `@prisma/client` are exactly **6.19.3**. TypeScript stays at 5.2.2 and `prisma/schema.prisma` keeps its models.
- What is sent to clients stays byte for byte the same, `{ type: "Buffer", data: number[] }` included.
- The log line has no user id, address, email or input.
- Read environment variables only through `@repo/env`. No new ones here.
- `.gitignore` and `pulumi/stacks` stay out of every commit. No push, pull request or deployment without the user's go-ahead.
- Don't run builds or tests while another agent's browser tests run on the same machine.

## Review Focus

1. The image builds but doesn't start, because the Prisma CLI misses a package: Task 1, Step 6 starts it.
2. Bytes that were a `Buffer` are now a `Uint8Array`, which `JSON.stringify` turns into `{"0": …}` without an error: Task 1, Step 1.
3. `salt.equals` doesn't exist any more, so every call is refused as signed out: Task 1, Step 1.
4. A current tab is counted as an old one, because it calls `journal.getTestJournals` or `user.setSalt`: Task 2, Step 1.
5. A tab that saves all day fills the log: one line per connection, Task 2, Step 1.

---

### Task 1: Prisma 6.19 (branch `prisma-6`)

**Files:**
- Modify: `package.json`, `pnpm-lock.yaml`, `scripts/copy-build-output.sh`
- Modify: `apps/trpc-server/src/{bytes,session}.ts`, `apps/trpc-server/src/sync/{documents,userWrite}.ts`, and whatever else `tsc` reports about `Buffer`
- Test: `apps/trpc-server/src/bytes.test.ts` (new), `apps/trpc-server/src/session.test.ts`

**Interfaces:**
- Produces: `withBytesJson(entry)` takes `ciphertext`, `iv` and `stampedIv` as `Uint8Array | null`. `Session.salt` is `Uint8Array | null`. `hasCurrentSalt(session, user): boolean` keeps its signature.

- [ ] **Step 1: Write the failing tests**

```ts
// bytes.test.ts
it("sends bytes in the same form whether they are a Buffer or a Uint8Array", () => {
  const sent = { type: "Buffer", data: [1, 2, 255] };
  for (const bytes of [Buffer.from([1, 2, 255]), new Uint8Array([1, 2, 255])]) {
    const entry = withBytesJson({ ciphertext: bytes, iv: bytes });
    expect(JSON.parse(JSON.stringify(entry))).toEqual({ ciphertext: sent, iv: sent });
  }
  expect(withBytesJson({ ciphertext: null, iv: null })).toEqual({ ciphertext: null, iv: null });
});

// session.test.ts, with the user's salt as Prisma 6 returns it
it("compares salts by their bytes, not by their type", () => {
  const user = { salt: new Uint8Array([1, 2]) } as User;
  expect(hasCurrentSalt({ userId: "", salt: Buffer.from([1, 2]) }, user)).toBe(true);
  expect(hasCurrentSalt({ userId: "", salt: Buffer.from([1, 3]) }, user)).toBe(false);
  expect(hasCurrentSalt({ userId: "", salt: null }, user)).toBe(false);
});
```

- [ ] **Step 2: Run them.** `pnpm exec vitest run --project trpc-server bytes session`. Expected: both fail, with `toJSON` and `equals` not being functions.
- [ ] **Step 3: Upgrade.** Set both versions to `6.19.3` in `package.json`, `pnpm install`, `pnpm exec prisma generate`.
- [ ] **Step 4: Adapt the code.** Convert with `Buffer.from(bytes)` where bytes are compared or sent, not where they are read. In `documents.ts`, `Stored` maps `Uint8Array` to `Binary`. No casts to `Buffer`.
- [ ] **Step 5: Check.** `pnpm run test`, `pnpm run test:mongo`, `pnpm run lint`, and `tsc --noEmit` in `apps/trpc-server`, `apps/web`, `apps/mailer` and `packages/common`. Expected: all pass, with as many tests as before plus the new ones.
- [ ] **Step 6: Build the image and start it.** pnpm keeps the CLI's own dependencies (`@prisma/config` and its packages) beside each package, and `copy-build-output.sh` copies only one level of them. If the container fails with `Cannot find module`, copy the production dependencies of `prisma` completely, such as with `pnpm deploy` into a temporary folder, rather than naming packages one by one.
  Run the Docker test stack. Expected: `prisma db push` and the seed succeed, `/api/info` answers, and the path in `prismaQueryEngineLibrary` (`pulumi/app/stack.ts`) exists in the image.
- [ ] **Step 7: Run all browser tests** against that image. Expected: all pass.
- [ ] **Step 8: Commit** as "Upgrade Prisma to 6.19".

---

### Task 2: Count old tabs (branch `count-old-tabs`)

**Files:**
- Create: `apps/trpc-server/src/oldClients.ts`
- Modify: `apps/trpc-server/src/createServer.ts`, `docs/old-clients.md`
- Test: `apps/trpc-server/src/createServer.test.ts`

**Interfaces:**
- Produces: `noteOldClient(connection: object, procedure: string): void`, which logs `Old client: <procedure>` the first time it's called for a connection, and nothing after that.

What counts as old: any connection to `/trpc`, noted as `/trpc` when it opens, and on `/orpc` a call of `journal.createJournal`, `journal.updateJournal`, `journal.updateJournalStatus`, `journal.getJournals` or `user.updatePassword`.

- [ ] **Step 1: Write the failing tests** in `createServer.test.ts`, over real sockets as the others there, with `console.log` spied on:

```ts
it("notes an old client on /trpc once per connection", …)      // two calls, one line: "Old client: /trpc"
it("notes an old client on /orpc once per connection", …)      // getJournals twice, one line: "Old client: journal.getJournals"
it("doesn't note what current clients call", …)                // getTestJournals, setSalt, sync.pull: no line
it("logs nothing about the user", …)                           // no line contains the user's id or email
```

- [ ] **Step 2: Run them.** `pnpm exec vitest run --project trpc-server createServer`. Expected: the first two fail, because nothing is logged.
- [ ] **Step 3: Implement.** A `WeakSet` of connections in `oldClients.ts`. On `/orpc`, use an interceptor of the `RPCHandler`, which knows the procedure's path; the context object is one per connection and can be the key.
- [ ] **Step 4: Run them again,** then `pnpm run test`. Expected: all pass.
- [ ] **Step 5: Update `docs/old-clients.md`.** Replace "Nothing counts them yet: the server doesn't log connections." with how to count them (`kubectl logs`, the text to search for, and that the log ends with the pod). Say that the steps under "The order" are now done at the switch to Postgres, with a link to the design.
- [ ] **Step 6: Commit** as "Log when a tab with the old code connects".
