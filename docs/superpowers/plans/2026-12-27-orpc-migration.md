# oRPC Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the web app and its API server from tRPC to oRPC without changing what either does, while tabs already open on the old client keep working.

**Architecture:** The procedures become oRPC procedures, served over WebSocket at `/orpc`. One adapter file exposes the same procedures at `/trpc` for old tabs, so no logic exists twice. The browser client wraps a reconnecting socket, because oRPC 1.x doesn't reconnect by itself as tRPC's client did.

**Tech Stack:** `@orpc/server` and `@orpc/client` 1.17.4, `partysocket` 1.3, `ws` 8, Zod 3.25, Vitest, Playwright

**Spec:** `docs/superpowers/specs/2026-12-27-offline-sync-design.md`, section "1. oRPC migration", and [the ticket](https://app.clickup.com/t/wdu9v7f8ut)

## Global Constraints

- Use oRPC **1.17.4**. https://orpc.dev/docs describes the 2.0 beta, whose API differs (`connect`, `@orpc/server/websocket`). Trust the installed types.
- Zod must be **3.25.76** in the root and `packages/env`. With 3.22.4, every procedure that has an input fails with `INTERNAL_SERVER_ERROR`, because it has no Standard Schema support.
- TypeScript stays at 5.2.2. Relative imports in `trpc-server` need `.ts`, and types need `import type`.
- The `/trpc` replies must stay as they are now, including bytes as `{ type: "Buffer", data: number[] }`.
- Same procedure names: `journal.{getJournals,getTestJournals,createJournal,updateJournal,updateJournalStatus}` and `user.{updatePassword,setSalt,updateNotifications}`.
- Read environment variables only through `@repo/env`. This plan adds none.
- Work on a branch `orpc-migration` off `main`. Leave the existing `.gitignore` edit out of every commit.

One intended difference: an unexpected server error reaches the new client as "Internal server error" instead of its real message. The server logs the original.

## Review Focus

1. The connection drops and the user keeps typing: the save waits and goes through after reconnecting (Task 3).
2. A request arrives before the session lookup finishes: it's answered, not lost (Task 2).
3. A tab opened before the deploy saves an entry: it works through `/trpc` (Task 2).
4. The connection is replaced while a call is waiting for it: the call fails, rather than hanging and blocking every later autosave (Task 3).
5. A handler fails with something other than an authorization error: the client gets that error, not `UNAUTHORIZED` (Task 1).

## Files

| File | Responsibility |
| --- | --- |
| `apps/trpc-server/src/index.ts` | `publicProcedure`, `authorizedProcedure` |
| `apps/trpc-server/src/context.ts` | What a connection gives every procedure |
| `apps/trpc-server/src/bytes.ts` (new) | How bytes are sent as JSON |
| `apps/trpc-server/src/legacyTrpc.ts` (new) | The same procedures for old tRPC clients |
| `apps/trpc-server/src/server.ts` | Entry point: listens on 3333 |
| `apps/trpc-server/src/createServer.ts` (new) | Sends each socket to oRPC or tRPC by path |
| `apps/web/src/services/rpcConnection.ts` (new) | A socket that reconnects, and calls that wait for it |
| `apps/web/src/services/rpc.ts` (replaces `trpc.ts`) | The app's client and `resetRpc` |

---

### Task 1: Procedures on oRPC

**Files:**
- Modify: `package.json`, `packages/env/package.json`, `apps/trpc-server/package.json`, `pnpm-lock.yaml`
- Modify: `apps/trpc-server/src/{index,context,router}.ts`, every file in `src/journal` and `src/user`
- Create: `apps/trpc-server/src/bytes.ts`, `apps/trpc-server/src/testClient.ts`
- Test: the existing `*.test.ts` in `apps/trpc-server/src`

**Interfaces:**
- Produces:
  - `interface Context { session: Promise<Session | null>; prisma: PrismaClient; mongoClient: MongoClient }`
  - `createContext(cookie?: string): Context`
  - `appRouter`, a plain object `{ journal, user }`, and `type AppRouter = typeof appRouter`
  - `bytesSchema`, `type BytesJson = { type: "Buffer"; data: number[] }`, `toBytesJson(bytes: Buffer | null): BytesJson | null`
  - `createTestClient(session: Session | null): RouterClient<AppRouter>`

- [ ] **Step 1: Install.** Set `zod` to `^3.25.76` in both files. In `trpc-server`, add `@orpc/server@1.17.4` and `@orpc/client@1.17.4`, raise `ws` to `^8.18.1`, add `@types/ws` as a dev dependency, and keep `@trpc/server`. Run `pnpm install && pnpm run test`. Expected: 160 tests pass.

- [ ] **Step 2: Move the tests to the new client.** `createTestClient` returns `createRouterClient(appRouter, { context })` with the Prisma and Mongo mocks and `session: Promise.resolve(session)`. Replace each `appRouter.createCaller(...)` with it, and `TRPCError` with `ORPCError`. The two rejection tests in `updateJournalStatus.test.ts` pass even if nothing is thrown, so rewrite them:

```ts
await expect(
  client.journal.updateJournalStatus({ id: testJournal.id, status: "ACTIVE" })
).rejects.toMatchObject({
  code: "BAD_REQUEST",
  message: "Cannot update deleted journal",
});
// and for an ACTIVE entry set to DELETED: "Cannot delete active journal"
```

- [ ] **Step 3: Add the new cases.** In `authorizedProcedure.test.ts`:

```ts
it("passes on a handler's own error", async () => {
  prismaMock.journal.findMany.mockRejectedValue(new Error("database is down"));
  await expect(getTestJournals(validSession)).rejects.toThrow("database is down");
});

it("rejects invalid input", async () => {
  await expect(
    createTestClient(validSession).journal.updateJournal({ id: 5 } as any)
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
});
```

In `getTestJournals.test.ts`, "sends bytes as JSON": a journal with `ciphertext: Buffer.from([1, 2])` and `iv: null` comes back with `{ type: "Buffer", data: [1, 2] }` and `null`.

- [ ] **Step 4: Run them.** `pnpm exec vitest run --project trpc-server`. Expected: FAIL, the router isn't an oRPC router yet.

- [ ] **Step 5: Port the procedures.**
  - `publicProcedure = os.$context<Context>()`. `authorizedProcedure` awaits `context.session`, and throws `ORPCError("UNAUTHORIZED")` with "No session" or "Bad salt" under the same conditions as now.
  - Keep `next()` **outside** any `try`/`catch`. In oRPC it throws the handler's errors, so today's catch-all would turn them all into `UNAUTHORIZED`. A failed session or user lookup is still logged and becomes `UNAUTHORIZED`.
  - `createContext` starts `getSession(cookie)` without awaiting it, and attaches an empty `catch` so a failure with no calls doesn't crash the process.
  - Handlers keep their bodies: `.query`/`.mutation` become `.handler`, `ctx` becomes `context`, `TRPCError({ code, message, cause })` becomes `ORPCError(code, { message, cause })`.
  - `bytesSchema` replaces the repeated `{ type, data }` schemas. `getJournals` and `getTestJournals` return `ciphertext` and `iv` through `toBytesJson`. This keeps the reply the same and gives the client a true type.

- [ ] **Step 6: Run the tests.** Same command. Expected: PASS. `server.ts` doesn't type-check until Task 2.

- [ ] **Step 7: Commit** `Move the API procedures to oRPC`.

### Task 2: Serve oRPC, and tRPC for old tabs

**Files:**
- Create: `apps/trpc-server/src/createServer.ts`, `apps/trpc-server/src/legacyTrpc.ts`
- Modify: `apps/trpc-server/src/server.ts`, `caddy/Caddyfile`
- Test: `apps/trpc-server/src/createServer.test.ts`

**Interfaces:**
- Consumes: `appRouter`, `createContext`, `Context` (Task 1)
- Produces: `createServer(): http.Server` (not yet listening), serving WebSockets at `/orpc` and `/trpc`; `legacyRouter`, a tRPC router

- [ ] **Step 1: Write the failing tests** against `createServer().listen(0)`, with `./session.ts`'s `getSession` mocked and real `ws` connections. Keep `@trpc/client` as a dev dependency of `trpc-server` for the old client.

```ts
it("answers an oRPC client")                 // getTestJournals resolves to []
it("answers a call made before the session is loaded") // getSession resolves after 100 ms
it("rejects a client that isn't signed in")  // code "UNAUTHORIZED"
it("rejects invalid input")                  // code "BAD_REQUEST"
it("hides an unexpected error's message")    // "Internal server error", and it is logged
it("looks the session up once per connection") // two calls, getSession called once
it("still answers a tRPC client")            // createJournal returns { id }; bytes arrive as { type, data }
it("gives a tRPC client the same errors")    // data.code "BAD_REQUEST", "Cannot delete active journal"
it("refuses other paths")                    // connecting to /other fails
```

- [ ] **Step 2: Run** `pnpm exec vitest run createServer`. Expected: FAIL, no such module.

- [ ] **Step 3: Implement `createServer`.** One HTTP server and two `WebSocketServer({ noServer: true })`, chosen by pathname on `upgrade`; destroy the socket for any other path. Call `RPCHandler#upgrade` (from `@orpc/server/ws`) synchronously on connection, or early messages are lost. That's why `Context.session` is a promise. Log errors with an `onError` interceptor.

- [ ] **Step 4: Implement `legacyRouter`.** For each procedure: a tRPC procedure with `z.any()` input that runs `call(procedure, input, { context })` from `@orpc/server`. `getJournals` and `getTestJournals` are queries, the rest mutations. Turn an `ORPCError` into a `TRPCError` with the same code and message. Start the file with a comment saying it's for tabs opened before the oRPC client was deployed, and can be deleted once none are left.

- [ ] **Step 5: Wire it up.** `server.ts` listens on 3333. In the Caddyfile, `@rpc path /orpc /trpc` goes to `localhost:3333`; update its comment.

- [ ] **Step 6: Verify.** `pnpm exec vitest run --project trpc-server` passes, `pnpm exec tsc -p apps/trpc-server` prints nothing, and `pnpm --filter trpc-server run build` writes `dist/index.js`.

- [ ] **Step 7: Commit** `Serve oRPC, and tRPC for tabs that are already open`.

### Task 3: A connection that recovers

**Files:**
- Create: `apps/web/src/services/rpcConnection.ts`
- Modify: `apps/web/package.json` (add `@orpc/client@1.17.4`, `@orpc/server@1.17.4`, `partysocket@^1.3.0`; `ws` as a dev dependency)
- Test: `apps/web/src/services/rpcConnection.test.ts`

**Interfaces:**
- Produces: `connect(url: string): { link: ClientLink<{}>; opened: Promise<void>; close(): void }`

- [ ] **Step 1: Write the failing tests** against a small oRPC server on a random port, which the test can stop and start:

```ts
it("makes calls")
it("sends a call made while disconnected once it reconnects") // stop, call, start: resolves
it("fails a call that was under way when the connection dropped") // rejects, and isn't sent again
it("fails a waiting call when the connection is closed for good") // stop, call, close(): rejects
```

The third matters because repeating a `createJournal` that had reached the server would create a second entry.

- [ ] **Step 2: Run** `pnpm exec vitest run rpcConnection`. Expected: FAIL, no such module.

- [ ] **Step 3: Implement `connect`** with `WebSocket` from `partysocket` and `RPCLink` from `@orpc/client/websocket`.
  - Socket options: `minReconnectionDelay: 500`, `maxReconnectionDelay: 10_000`, `connectionTimeout: 10_000`.
  - An interceptor on the link waits for the socket to be open before `next()`. Without it, a call made between attempts fails with "Cannot send message, WebSocket is not open."
  - `close()` rejects the calls still waiting.

- [ ] **Step 4: Run the tests.** Expected: PASS.

- [ ] **Step 5: Commit** `Add an oRPC connection that reconnects`.

### Task 4: Move the web app over

**Files:**
- Create: `apps/web/src/services/rpc.ts`. Delete: `apps/web/src/services/trpc.ts`
- Modify: `apps/web/src/services/{crypto,journal}.ts`, `apps/web/src/components/QuillEditor.tsx`, `apps/web/src/components/modals/DeleteEntryModal.tsx`, `apps/web/src/pages/settings.tsx`, `apps/web/package.json` (remove both `@trpc` packages)
- Test: existing Playwright tests

**Interfaces:**
- Consumes: `connect` (Task 3), `AppRouter` (Task 1)
- Produces: `rpc: RouterClient<AppRouter>`, a constant; `resetRpc(): Promise<void>`, which resolves once the new connection is open

- [ ] **Step 1: Write `rpc.ts`.** `rpc` is `createORPCClient` over a link that forwards to the current connection, so `resetRpc` swaps the connection and not the client. In the browser, connect while the module loads, as now, to the page's origin with `http` → `ws`, `:3000` → `:3333` and the path `/orpc`. On the server, never connect. Import `AppRouter` with `import type`.

- [ ] **Step 2: Update the callers.** `trpc.x.y.query(input)` and `.mutate(input)` become `rpc.x.y(input)`. Send bytes as `Buffer.from(bytes).toJSON()` and drop the `as any`. Dates now arrive as `Date`, not strings. `CachedJournal` allows both, and every reader already wraps them in `new Date()` or `dayjs()`.

- [ ] **Step 3: Check types and tests.** `pnpm exec tsc --noEmit --incremental false -p apps/web` prints nothing, `pnpm run test` passes, and `git grep -n trpc -- apps/web/src` finds only the type import from `trpc-server/src/router`.

- [ ] **Step 4: Run the browser tests** on the production image. Start it with `pnpm run docker:test`, then run `pnpm run e2e:test` with the variables the "Test Run" workflow sets. Expected: all pass, notably `autosave`, `passwordChange` and `undecryptable`. `passwordChange.spec.ts` looks for `"journals"` in the raw reply; if it times out on `html[data-sync-held]`, match the oRPC message instead of removing the check.

- [ ] **Step 5: Check an old tab by hand.** Open an entry in the image built from `main`, replace the container with this branch's (same database), and type in the tab without reloading. Expected: it reconnects and the edit is saved.

- [ ] **Step 6: Commit** `Use oRPC in the web app`.

### Task 5: Documentation

**Files:**
- Create: `docs/openapi.md`
- Modify: `CLAUDE.md`, `pulumi/README.md`, comments in `packages/common/auth/options.ts` and `packages/env/index.ts`

- [ ] **Step 1: Update what mentions tRPC**, including "Request routing", "Auth" (`resetRpc`) and `/orpc` in `CLAUDE.md`. Say that `/trpc` is temporary and why. The app keeps the name `trpc-server` for now.

- [ ] **Step 2: Write `docs/openapi.md`**, about a page, for future Swift and Kotlin clients:
  - `OpenAPIHandler` from `@orpc/openapi` can serve the same router over HTTP, with `.route({ method, path })` on each procedure, and generate the spec that client generators read.
  - Three things to settle first: sign-in without a browser cookie; the salt check, which relies on one long connection; and bytes, which should be base64 instead of number arrays.
  - A native client must match the encryption in `crypto.ts`: PBKDF2-SHA-256, 100,000 iterations, 16-byte salt, AES-GCM 256, 12-byte IV.

- [ ] **Step 3: Verify the whole branch.** `pnpm run lint`, `pnpm run test` and `pnpm run build` pass.

- [ ] **Step 4: Commit** `Document the oRPC server`.

---

## Afterwards, in its own PR

Once this is deployed to production and old tabs have had time to reload, remove `legacyTrpc.ts`, its tests, `/trpc` in the Caddyfile and the last `@trpc` packages, and rename `trpc-server` to `rpc-server` (its folder, `packages/env`, pm2, Dockerfiles, Compose, `scripts/copy-build-output.sh`, Vitest, Pulumi's port name and docs). The ticket stays open until then.
