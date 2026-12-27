# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Journaling Place is an end-to-end encrypted journaling app (https://journaling.place). It's a pnpm-workspaces + Turborepo monorepo (Node >= 22.18, which runs TypeScript directly; `package.json` pins the pnpm version) backed by MongoDB via Prisma. `packages/env` describes and validates every environment variable, and all code reads them through it (`.claude/rules/env.md`); `.env.example` lists the ones to set in development; the root `.env` is loaded by the apps in development. It can be a symlink to one of several `.env.*` files, such as `.env.local`; git and Docker builds ignore them all except `.env.example`.

## Commands

Run from the repo root unless noted.

- `pnpm install` — installs every workspace in `pnpm-workspace.yaml`. A workspace can only import what it or the root `package.json` declares, so declare new imports there. A dependency's install scripts run only if `allowBuilds` in `pnpm-workspace.yaml` permits it. `pulumi/` and `packages/aws/cdk` are separate npm projects with their own `package-lock.json`
- `pnpm run dev` — `prisma db push` + seed prompts, then `turbo run dev` for all apps (web on :3000, tRPC WebSocket server on :3333, email previews on :3002)
- `pnpm run dev:web` — only `web` and `trpc-server`
- `pnpm run docker:dev:up` — full dev stack in Docker (app + Mongo replica set) on http://localhost:8080; takes its settings from `.env.docker`, or from `.env.example` if there isn't one. `scripts/docker-dev.sh` passes that file to Compose with `--env-file`, and the app gets only the variables that `docker-compose.dev.yml` names, so add new ones there too (and to `apps` in `packages/env`); the root `.env` is hidden from the container. After dependencies change, run `pnpm run docker:dev:up --build -V` to rebuild the image and replace its `node_modules` volumes. All mail goes to Mailpit (http://localhost:8025), except sign-in links for `TEST_USER_EMAIL`, if set
- `pnpm run docker:test` — the production image (`Dockerfile`) on http://localhost:8080 with a local Mongo replica set. It needs no env file or secrets: `docker-compose.test.yml` and its base set every app variable, with test-only signing keys, and sends all mail to Mailpit (http://localhost:8025). Both Docker stacks are layered on `docker-compose.yml` (`-f docker-compose.yml -f docker-compose.<dev|test>.yml`), which holds the shared Mongo (built from `mongo/`), Mailpit and app settings and doesn't run by itself. Mongo's root password is `MONGO_PASSWORD`, or `local-password` if that is unset; Mongo sets it only when it creates its data
- `pnpm run send-potd` — sends the prompt of the day to every subscriber in the database right away. Nothing sends it on a schedule in development. It needs the app's environment; in the Docker dev stack, run `docker compose exec app pnpm run send-potd`
- `pnpm run build` — builds `apps/*` (Next.js standalone output; `trpc-server` is bundled with esbuild by its `build.ts`, and the prompt-of-the-day job in `mailer` with `ncc`)
- `pnpm run lint` — `next lint` in `apps/web`
- `pnpm run test` — the unit tests of every workspace, with Vitest. `vitest.config.mts` lists the workspaces that have some; tests sit next to the code as `*.test.ts`. `pnpm run test:watch` reruns them on changes
- Single test: `pnpm exec vitest run updateJournalStatus` (or `-t "<name>"`), or one workspace with `--project trpc-server`
- `pnpm run e2e:test` — Playwright tests in `packages/e2e` against a running deployment, using `test.env` (needs `BASE_URL`/`BETTER_AUTH_URL`, `MONGO_URI`, `TEST_USER_EMAIL`; with `VERSION_LABEL` set, global setup waits until `/api/info` reports that version, otherwise it tests whatever is deployed). The `Test` workflow runs them against a deployed `staging` or `production` over Tailscale, like the e2e step of `k8s-deploy.yaml`. The `Test Run` workflow (`test-run.yaml`) tests a branch without deploying it: it builds the image and runs the tests against the Docker test stack inside the runner. It uses no GitHub secrets, and runs on every push to a non-draft pull request (and when a draft is marked ready), unless it only changes Markdown or `pulumi/`, or on demand. `packages/e2e` → `pnpm run test:dev` uses `.env` instead. A test that needs its own login or signs out should use `utils/newSignedInPage.ts`, as `tests/auth.spec.ts` does, so that it doesn't end the session saved in `storageState.json`, which the other tests share
- Local e2e (as done in a cloud session): run MongoDB as a single-node replica set (Prisma needs one), e.g. `docker run -d --network host mongo:8 --replSet rs0` then `rs.initiate()`; export `.env` (incl. `VERSION_LABEL`, `TEST_USER_EMAIL`), `pnpm run dev:web`, then in `packages/e2e`: `pnpm exec playwright test`. Set `EMAIL_SERVER` even without an SMTP server, e.g. to `smtp://localhost:1025`, because it's required. Sign-in works without one because `sendMagicLink` writes the magic link for `TEST_USER_EMAIL` to the `testing` collection. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to use a preinstalled Chromium and `PLAYWRIGHT_VIDEO=off` if Playwright's ffmpeg isn't installed
- `pnpm exec prisma generate` / `pnpm exec prisma db push` — schema is `prisma/schema.prisma` (MongoDB, so no migrations; `db push` only)
- `pnpm run update-dockerfiles` — regenerates the `COPY <workspace>/package.json` block in `Dockerfile`/`Dockerfile.dev`; run after adding or removing a workspace

## Signing in locally

To use the app in a browser, sign in with this test account unless asked to use another:

- Email: `claude@example.com`
- Journal password: `testpassword` (the one the e2e tests use)

Request a link at http://localhost:8080/signin, then get it from Mailpit's API and open it in the same browser:

```bash
id=$(curl -s 'http://localhost:8025/api/v1/search?query=to:claude@example.com+subject:%22Sign+in%22' | jq -r '.messages[0].ID')
curl -s "http://localhost:8025/api/v1/message/$id" | jq -r .Text | grep -o 'http://localhost:8080[^[:space:]]*'
```

The first sign-in on a new database creates the account, and the app then asks for a new password: use the one above. The sign-in page redirects anyone already signed in, so log out first to switch accounts.

These are only for the local Docker stacks. They're public, so never use them on `staging` or `production`.

## Code graph (codebase-memory-mcp)

`.mcp.json` registers [codebase-memory-mcp](https://github.com/DeusData/codebase-memory-mcp), which indexes the repo into a local graph (stored in `~/.cache/codebase-memory-mcp`, never in the repo). Use it for structural questions, such as who calls a function or what a change affects; use grep for literal text, config values and docs.

- The index starts empty: call `index_repository` with the repo's absolute path once per checkout (about a second). It then refreshes itself while the MCP session is open.
- Take the `project` argument from `list_projects`; it's derived from the checkout path.
- claude.ai project threads don't load `.mcp.json`. There, run the same tools from the shell: `npx -y codebase-memory-mcp@0.13.0 cli index_repository --repo-path "$PWD"`, then e.g. `... cli trace_path --project <project> --function-name processJournal --direction inbound`. CLI indexes don't refresh themselves, so re-index after edits.
- `pnpm run graph:start` starts a permanent daemon and opens the graph UI at http://127.0.0.1:9749; `graph:status` and `graph:stop` check and stop it. If an MCP session already runs a daemon, `graph:start` reuses that one, which stops with its last session; run `graph:stop` first for a permanent one. `graph:stop` also cuts off any session using the daemon.
- `pnpm run graph:index` re-indexes the repo from the shell. `pnpm run graph <args>` runs any other command of the pinned version, e.g. `pnpm run graph cli list_projects`.
- The version is pinned in `.mcp.json`, in the `graph` script in `package.json` and above; bump them together. Don't run the tool's own `install` command for this repo: it adds hooks, skills and agents to your home directory, and a second copy of the server.

## Architecture

### Apps and packages
- `apps/web` — Next.js 14 (pages router) UI plus a few API routes (`/api/auth` via Better Auth, `/api/prompt`, `/api/info`, `/api/email/unsubscribe`). Redux store in `src/store`, react-query, Tailwind, Quill editor. Imports use the `src/...` path alias.
- `apps/trpc-server` — standalone tRPC server served **over WebSockets** on port 3333 (`src/server.ts`). Routers: `journal` and `user`. The web app imports the `AppRouter` type directly from `trpc-server/src/router`.
  - It is an ES module, and so is `packages/common`. Node runs its TypeScript as it is in development, so relative imports and those from `common` need their full path with `.ts`, and types need `import type`. `tsc` checks both.
- `apps/mailer` — the welcome and prompt-of-the-day emails, written in [React Email](https://react.email) (`emails/`) and sent with Nodemailer (`index.tsx`). The web app imports it as `mailer` and bundles it. `pnpm --filter mailer run dev` previews the emails on http://localhost:3002, with each template's `PreviewProps`; `pnpm run dev` starts it too. Style elements inline, because many email clients ignore stylesheets. Sign-in emails are in the web app (`src/auth/sendMagicLink.ts`), and the unsubscribe pages there still use Pug.
  - The logo is `assets/logo.png`, rendered from `assets/logo.html`, which says how. `assets/logo.svg` is the same logo with its lettering as outlines, for use outside email, where SVGs often don't show. Emails and the unsubscribe pages load it from the Cloudflare R2 bucket `journaling-place-assets`, as https://assets.journaling.place/email-logo.png. Upload a changed one under a new name (`wrangler r2 object put journaling-place-assets/<name> --file apps/mailer/assets/logo.png --content-type image/png --remote`), because mail apps cache images. Keep the old ones, and `jp-logo-b.png` on `cdn.journaling.place`: emails already sent link to them.
  - `prompt-of-the-day.ts` sends the "prompt of the day" email to every subscriber and exits. It's the only part that is built. In deployments a Kubernetes CronJob runs it daily from the app's image with the package's `prompt-of-the-day` script (`pulumi/app/stack.ts`), unless `jp:promptOfTheDayEmail` is `false`, as in `staging`. A run is never retried, because that would email everyone again.
- `packages/common` — shared Prisma and Mongo clients and Better Auth settings, plus Vitest mocks (`common/prisma/mock.ts` replaces the Prisma client with an in-memory fake via `vitest-mock-extended`; it's wired in as one of `trpc-server`'s `setupFiles`, so extend its mock implementations when a new test needs another Prisma call).
- `packages/env` — every environment variable, with its description and Zod schema, and which app gets which. `env` checks a variable when it's read; `appEnv(app)` checks all of an app's at once. It's one file, because the tools that load it disagree on how TypeScript files import each other.
- `scripts/seed.mjs` — upserts journaling prompts from `data/prompts.json`.

### Request routing
In the browser, the tRPC client (`apps/web/src/services/trpc.ts`) connects by WebSocket to the page origin, swapping `:3000` for `:3333` locally. In deployments, Caddy routes `/trpc` to `localhost:3333` and everything else to Next.js on 3000 (`caddy/Caddyfile`), serving both on 8080. Caddy and both processes run in the same container, under `pm2-runtime` (`pm2/ecosystem.config.ts`, started by `scripts/start.sh`, the image's `CMD`). `Dockerfile.dev` does the same with each app's `dev` script (`pm2/ecosystem.dev.config.ts`, `scripts/start-dev.sh`), with tini as PID 1 (`init: true` in `docker-compose.dev.yml`) to clean up the processes those scripts leave behind. The ecosystem files are TypeScript, typed by `pm2/ecosystem.types.ts`; pm2 reads only JS or JSON configs, so each has a `.js` shim that `require`s it, and Node strips the types as it loads (no build step). Paths in them are relative to the repo root, where the start scripts run pm2. They pass each app its validated variables from `packages/env` (`env`) and hide the container's others (`filter_env`), so a bad variable stops the container at startup, and an undeclared one never reaches an app. Development doesn't use `pm2-dev`, which would restart `next dev` on every change.

### Auth
[Better Auth](https://www.better-auth.com) with email magic links and **sessions stored in MongoDB** (`apps/web/src/auth/auth.ts`). The sign-in page is `apps/web/src/pages/signin.tsx`, and the browser uses `useSession`, `getSessionUser` and `refreshSession` from `src/services/authClient.ts`. Every session lookup reloads the user from the database and includes their `salt`.

- **The web app signs users in; the tRPC server only reads their sessions** (`apps/trpc-server/src/session.ts`), once per connection. Each has its own Better Auth instance, and `packages/common/auth/options.ts` holds the settings they must share. `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` must match too, as they decide how the session cookie is signed and named. Keep anything that sends email in the web app's `auth.ts`, so the tRPC server doesn't bundle the mailer.
- **A password change shuts out clients with the old key.** The tRPC server keeps the salt from when the client connected, and `authorizedProcedure` (`apps/trpc-server/src/index.ts`) rejects calls once it differs from the database ("Bad salt"). Don't replace this with revoking sessions: tabs share a session, and a second tab would go on saving entries encrypted with the old key. After changing the salt, the client must call `refreshSession()` and reconnect tRPC (`resetTRPC`).
- **Session reads have their own rate limit** (`apps/web/src/auth/rateLimit.ts`). Better Auth's count only starts over after a whole window without a request, so with its default of 100 per 10 seconds, steady page loads from one address end in 429s, which look like being signed out. The e2e tests, which all come from one address, hit that. Rate limits are off in development.
- **`User.isEmailVerified` is Better Auth's `emailVerified`.** The `emailVerified` field and the `VerificationToken` model are NextAuth's, kept so that a rollback works.
- **`Verification` ids are plain strings**, not ObjectIds. The first sign-in of a user from before Better Auth writes one with an id of its own, which fails on an ObjectId column.
- **Unsubscribe links** carry an encrypted token (`apps/mailer/unsubscribeToken.ts`) in the format NextAuth used, so links in emails already sent keep working.

### End-to-end encryption (`apps/web/src/services/crypto.ts`)
- The server never sees plaintext or the password. Journals are stored as `ciphertext` + `iv` bytes.
- Key = PBKDF2(SHA-256, 100k iterations, per-user 16-byte `salt` stored on `User`) → AES-GCM 256, non-extractable. The `CryptoKey` and salt are persisted in IndexedDB (localForage `cryptoStore`).
- Password is verified by trying to decrypt the user's 5 most recently updated non-deleted journals (`journal.getTestJournals`); it's accepted if any one decrypts, so a single corrupt or stale journal can't lock the user out.
- Changing the password decrypts and re-encrypts every journal client-side and sends them in one `user.updatePassword` call with the new salt. The server rejects the call if any journal that isn't `DELETED` is missing from it, because that journal could never be decrypted again.
- Plaintext is a Quill Delta serialized as JSON before encryption.

### Client sync and search (`apps/web/src/services/journal.ts`)
Journals are cached in IndexedDB (`journalStore`) along with a `ts` watermark. `sync()` loads the cache, then pulls only journals with `updatedAt > ts` from `journal.getJournals` (cursor-paginated, 100 per page). The server sets the next `ts` 10 seconds before it reads the database, so an entry saved during a sync is in the next one. Syncs can overlap. `sync({ reset: true })` replaces the cache object, and a sync that started before it keeps its old one and stops writing to IndexedDB, so it can't give the new cache a `ts` that skips older entries. Decrypted text is indexed in-memory with FlexSearch for search. Journals are soft-deleted via `status` (`ACTIVE` → `TRASHED` → `DELETED`) so deletions propagate through the same incremental sync. An entry can only be deleted from the Trash page (`trashColumns` and `DeleteEntryModal`), which asks first; the server refuses to delete one that isn't `TRASHED`.

A journal that fails to decrypt doesn't block the app: `processJournal` flags it `decryptionFailed`, and after each sync `reportDecryptionFailures` opens the non-blocking `UndecryptableJournals` modal once for new failures. The list shows these entries as "Unable to decrypt this entry", and the editor opens them read-only so autosave can't overwrite their ciphertext. Only when *every* journal fails (a wrong key) does the blocking `DecryptionError` modal appear.

### Journal grid (`apps/web/src/components/JournalGrid`)
The Journal and Trash pages show their entries in a TanStack Table **V9** grid. V9's API differs from V8's: use the docs in `node_modules/@tanstack/react-table/skills` (under `apps/web`), which match the installed version. `features.ts` registers only the features, row models and sort functions the grid uses. All rows are sorted and paged in the browser, because the server can't read them. The sort order and page are atoms owned by `urlState.ts`, which keeps them in the URL; never put search text or anything else from an entry there. `useJournals` depends on `dataUpdatedAt` because a sync changes the cached entries in place.

### Design (`apps/web/src/styles`)
The app looks like a black pocket notebook: navigation is on the cover, and content is on ivory paper (charcoal in dark mode).

- **Every colour is a token.** `_themes.scss` holds a light and a dark map, which `notebook.scss` turns into CSS variables, with the dark ones under `.dark` on `<html>`. Tailwind's colours point at them (`bg-paper`, `text-ink-muted`), so components need no `dark:` variants. Don't use Tailwind's own palette (`gray-500`) or opacity modifiers (`bg-ink/50`), which don't work with variables. A new token needs a value in both maps, which `themes.test.ts` checks along with the text contrast, and an entry in `tokens` in `tailwind.config.js`.
- **SCSS draws the notebook, Tailwind does layout.** `notebook.scss` has the shared classes (`page`, `sheet`, `ribbon-tab`, `btn-primary`, `field`, …). They win over Tailwind utilities that set the same property. `entry.scss` restyles Quill, whose own stylesheet loads later, so its selectors have to be more specific.
- **Three voices.** `font-print` (Neuton) is for prompts, titles and the model's questions, `font-write` (Literata) for what the user wrote, and the system sans for controls. The ribbon's blue is only for the tab beside the current link, the app icon and the elastic band, and red only for errors.
- **Lines in the editor are 32px apart** whatever is in them, so give any new kind of block that `line-height` and no vertical margin.
- **Appearance** (System, Light or Dark) is kept in localStorage by `services/theme.ts`. A small inline script in `_document.tsx` applies it before the first paint, so the page doesn't flash.

### Autosave (`apps/web/src/services/autosave.ts`)
`QuillEditor` saves an entry a second after its last edit, and right away when the user leaves it within the app. Saves run one at a time, in order, so an edit made during a save is saved after it, and a slow first save can't create a second entry. Each opened entry has its own autosave, which keeps writing to that entry even if it finishes after another one is opened. The server refuses to save a `DELETED` entry, because a late save, such as from another tab, would put the deleted text back. An edit made less than a second before the tab is closed can still be lost.

### Follow-up questions and WebLLM (`apps/web/src/services/webllm.ts`)
The editor can ask a follow-up question about the entry being written (`FollowUpQuestion.tsx`), from a button or with Cmd/Ctrl+Return. [WebLLM](https://github.com/mlc-ai/web-llm) runs Llama 3.2 1B or 3B in a Web Worker in the browser, so the decrypted entry never leaves the device. `followUpQuestion.ts` sends the model the instructions in `followUpPrompt.ts`, the journaling prompt on the page, and the entry as a conversation: `entryConversation.ts` splits it into the opening text and each question with its answer, so the next question is about the latest answer. A long entry loses its oldest exchanges first. `QuillEditor.tsx` adds the question to the end of the entry as a blockquote, so it's encrypted and saved with it. The quote is marked `author: "model"` (`modelQuote`), which tells it apart from the user's own quotes.

- It's off unless the server runs with `USE_WEBLLM=1` or `true` (`jp:followUpQuestions` in the Pulumi app stack; on in `staging` and `production`), which `/api/info` reports to the page, and hidden in browsers without WebGPU. WebGPU needs HTTPS or localhost.
- `riskCheck.ts` looks for phrases that suggest self-harm or danger in what the user wrote (not the model's quotes) before the model is used or downloaded. A match shows support contacts (`SupportInfo.tsx`) instead of a question. Never leave this to the model: small ones ignore safety instructions or make things worse. The list will miss entries, so the contacts are also always available under the button. Add a case to `apps/web/src/services/riskCheck.test.ts` with each new phrase.
- The user picks the model next to the button, and the choice is kept in localStorage. `followUpModels` in `followUpQuestion.ts` lists them with their instructions: 1B gets a short prompt, and 3B the full one in `systemPrompt.ts`. 3B asks better questions, but hasn't been tried on a phone and may not fit in its memory.
- The models are 660 MB and 1.7 GB downloads, so the user has to agree first. The library is imported on demand to keep it out of the main bundle.
- The app serves the models' runtime files (`.wasm`, 26 MB for both) at `/webllm/<version>/`, because GitHub, where WebLLM gets them by default, sometimes refuses requests. The weights still come from Hugging Face. `webllmRuntime.json` lists the files with their checksums, and `pnpm run download-webllm` puts them in `apps/web/public/webllm`, which git ignores. The `dev` and `docker:dev:up` scripts and `Dockerfile` run it. After upgrading WebLLM or adding a model to `followUpModels`, update the list: `webllmRuntime.test.ts` fails if the version no longer matches.
- `webllm.worker.ts` changes private members of WebLLM so that long input doesn't run an iPhone out of GPU memory. That is why `@mlc-ai/web-llm` is pinned to an exact version: after an upgrade, test a long entry on an iPhone again.
- `patches/@mlc-ai__web-llm@0.2.89.patch` lets WebLLM run in Firefox on macOS, which allows a shader 9 storage buffers where WebLLM asks for 10. On such devices it passes one small input of the attention shaders in a uniform buffer instead. The patch is for that version only: after an upgrade, check whether it's still needed, make it again with `pnpm patch` if so, and test in Firefox on a Mac with an entry of a few hundred words, because short ones don't use every shader.
- `/dev/webllm` is a page for measuring load times and speed, which returns a 404 unless the server runs with `USE_WEBLLM=1`, and always in production builds (`NODE_ENV=production`, so `staging` too). To serve it on port 3100, without a database, run `USE_WEBLLM=1 PORT=3100 pnpm --filter web run dev`. Use e.g. `tailscale serve` to test on a phone.

### Deployment
The production Docker image (`Dockerfile`) runs `pnpm run test` and `pnpm run build` during the build, so failing unit tests break image builds. `k8s-deploy.yaml` builds and pushes the image once, then exports `.turbo` from the same build through the `turbo-cache` stage, so later deploys can reuse unchanged apps' builds. All deploy workflows in `.github/workflows` are `workflow_dispatch` only. The current target is Kubernetes via Pulumi (`k8s-deploy.yaml` + `pulumi/app`, see `pulumi/README.md`; `pulumi/` also has separate `mongodb`, `mailpit` and `namespace` projects for clusters without them). Stack config (`Pulumi.<stack>.yaml`, with encrypted secrets) lives in the private submodule `pulumi/stacks`, never in this public repo; see "Stack configuration" in `pulumi/README.md`.
