# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

The detail about some parts is in `.claude/rules/`, which Claude Code loads when it reads a file that the rule is for. Read the one below yourself before you plan a change, or change such a file with a shell command:

| Rule | What it's about |
| --- | --- |
| [`env.md`](.claude/rules/env.md) | Environment variables. Always loaded |
| [`encryption.md`](.claude/rules/encryption.md) | Keys, checking and changing the password |
| [`accounts.md`](.claude/rules/accounts.md) | Sessions, which salt is checked, one account at a time |
| [`sync-server.md`](.claude/rules/sync-server.md) | The `sync` router, and writing journals |
| [`sync-client.md`](.claude/rules/sync-client.md) | Entries on the device, sync, autosave |
| [`reviewing-versions.md`](.claude/rules/reviewing-versions.md) | Versions that were set aside |
| [`logging-out.md`](.claude/rules/logging-out.md) | Logging out in every tab |

## Overview

Journaling Place is an end-to-end encrypted journaling app (https://journaling.place). It's a pnpm-workspaces + Turborepo monorepo (Node >= 22.18, which runs TypeScript directly; `package.json` pins the pnpm version) backed by Postgres via Prisma. `packages/env` describes and validates every environment variable, and all code reads them through it (`.claude/rules/env.md`); `.env.example` lists the ones to set in development; the root `.env` is loaded by the apps in development. It can be a symlink to one of several `.env.*` files, such as `.env.local`; git and Docker builds ignore them all except `.env.example`.

## Commands

Run from the repo root unless noted.

- `pnpm install` — installs every workspace in `pnpm-workspace.yaml`. A workspace can only import what it or the root `package.json` declares, so declare new imports there. A dependency's install scripts run only if `allowBuilds` in `pnpm-workspace.yaml` permits it. `pulumi/` and `packages/aws/cdk` are separate npm projects with their own `package-lock.json`
- `pnpm run dev` — `prisma migrate deploy` + seed prompts, then `turbo run dev` for all apps (web on :3000, the API server, over WebSockets, on :3333, email previews on :3002)
- `pnpm run dev:web` — only `web` and `trpc-server`
- `pnpm run docker:dev:up` — full dev stack in Docker (app + Postgres) on http://localhost:8080; takes its settings from `.env.docker`, or from `.env.example` if there isn't one. `scripts/docker-dev.sh` passes that file to Compose with `--env-file`, and the app gets only the variables that `docker-compose.dev.yml` names, so add new ones there too (and to `apps` in `packages/env`); the root `.env` is hidden from the container. After dependencies or the Prisma schema change, run `pnpm run docker:dev:up --build -V` to rebuild the image and replace the volumes with its `node_modules` and Prisma client. All mail goes to Mailpit (http://localhost:8025), except sign-in links for `TEST_USER_EMAIL`, if set
- `pnpm run docker:test` — the production image (`Dockerfile`) on http://localhost:8080 with a local Postgres. It needs no env file or secrets: `docker-compose.test.yml` and its base set every app variable, with test-only signing keys, and sends all mail to Mailpit (http://localhost:8025). Both Docker stacks are layered on `docker-compose.yml` (`-f docker-compose.yml -f docker-compose.<dev|test>.yml`), which holds the shared Postgres (on `127.0.0.1:5433`), Mailpit and app settings and doesn't run by itself. The database's password is `POSTGRES_PASSWORD`, or `local-password` if that is unset; Postgres sets it only when it creates its data
- `pnpm run send-potd` — sends the prompt of the day to every subscriber in the database right away. Nothing sends it on a schedule in development. It needs the app's environment; in the Docker dev stack, run `docker compose exec app pnpm run send-potd`
- `pnpm run build` — builds `apps/*` (Next.js standalone output; `trpc-server` is bundled with esbuild by its `build.ts`, and the prompt-of-the-day job in `mailer` too; both use `packages/common/bundle.ts`)
- `pnpm run lint` — `next lint` in `apps/web`
- `pnpm run test` — the unit tests of every workspace, with Vitest. `vitest.config.mts` lists the workspaces that have some; tests sit next to the code as `*.test.ts`. `pnpm run test:watch` reruns them on changes
- `pnpm run test:postgres` — the tests that need a real Postgres, for concurrent writes, locks and `LISTEN`. They're named `*.postgres.test.ts`, and the script runs them against a temporary Postgres that it starts in Docker (arguments go to Vitest). They aren't part of `test`, which also runs where there's no Docker, such as in the image build, so run them after changing anything that writes journals. The other tests that need a database use PGlite, a Postgres inside the test process (`createPgliteTest`), which has one connection and so can't show a race
- `pnpm run test:migration` — the tests of `scripts/migrate-to-postgres`, which copies everything from MongoDB once ("Moving to Postgres" in `pulumi/README.md`). It starts a MongoDB and a Postgres in Docker
- Single test: `pnpm exec vitest run updateNotifications` (or `-t "<name>"`), or one workspace with `--project trpc-server`
- `pnpm run e2e:test` — Playwright tests in `packages/e2e` against a running deployment, using `test.env` (needs `BASE_URL`/`BETTER_AUTH_URL`, `DATABASE_URL`, `TEST_USER_EMAIL`; with `VERSION_LABEL` set, global setup waits until `/api/info` reports that version, otherwise it tests whatever is deployed). The `Test` workflow runs them against a deployed `staging` or `production` over Tailscale, like the e2e step of `k8s-deploy.yaml`. The `Test Run` workflow (`test-run.yaml`) tests a branch without deploying it: it builds the image and runs the tests against the Docker test stack inside the runner. It uses no GitHub secrets, and runs on every push to a non-draft pull request (and when a draft is marked ready), unless it only changes Markdown or `pulumi/`, or on demand. `packages/e2e` → `pnpm run test:dev` uses `.env` instead. What a test can't see or do in the app goes through `utils/database.ts`. The tests with a second account read its sign-in link from Mailpit at `MAILPIT_URL`, and are skipped without it, as on `staging` and `production`. A test that needs its own login or signs out should use `utils/newSignedInPage.ts`, as `tests/auth.spec.ts` does, so that it doesn't end the session saved in `storageState.json`, which the other tests share. The server allows 20 sign-ins a minute from one address and only starts to count again after a minute without any, so use `utils/newDevice.ts`, which doesn't sign in, wherever the session doesn't end. Opening a sign-in link has a limit of its own, also of 20. A test that is refused waits until it may go on (`utils/signIn.ts`), which happens on deployed sites, where Cloudflare sets the address. On the Docker test stack, `accountSwitch.spec.ts` signs in from an address of its own (a `cf-connecting-ip` header), to leave enough for the other files; it needs most of the 20 itself
- Local e2e (as done in a cloud session): run Postgres 18 or later, e.g. `docker run -d --network host -e POSTGRES_PASSWORD=password postgres:19`; export `.env` (incl. `DATABASE_URL`, `VERSION_LABEL`, `TEST_USER_EMAIL`), `pnpm exec prisma migrate deploy`, `pnpm exec prisma db seed`, `pnpm run dev:web`, then in `packages/e2e`: `pnpm exec playwright test`. Set `EMAIL_SERVER` even without an SMTP server, e.g. to `smtp://localhost:1025`, because it's required. Sign-in works without one because `sendMagicLink` writes the magic link for `TEST_USER_EMAIL` to the `TestSignInLink` table. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to use a preinstalled Chromium and `PLAYWRIGHT_VIDEO=off` if Playwright's ffmpeg isn't installed
- `pnpm exec prisma generate` — makes the client in `packages/common/prisma/generated`, which git ignores. `pnpm install` runs it too; run it after changing `prisma/schema.prisma`. `prisma.config.ts` tells the Prisma CLI where everything is, and loads the root `.env`
- `pnpm exec prisma migrate dev --create-only --name <name>` — makes a migration in `prisma/migrations` from a change to the schema. Read it before you commit it. Prisma can't express the constraints and the trigger at the end of the first migration, so it leaves them alone, and a change to them is written by hand. A migration also has to work for the previous version of the app, which still runs while a deploy replaces it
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
- `apps/trpc-server` — the API: a standalone [oRPC](https://orpc.dev) server, served **over WebSockets** on port 3333 (`src/createServer.ts`). Routers: `sync`, `journal` (only for checking a password) and `user`. The web app imports the `AppRouter` type directly from `trpc-server/src/router`. `docs/openapi.md` says how the same procedures could serve native apps.
  - It's still named after tRPC, which it used before.
  - oRPC is version 1. The docs on its website are for the 2.0 beta, whose API differs, so go by the installed types.
  - It is an ES module, and so is `packages/common`. Node runs its TypeScript as it is in development, so relative imports and those from `common` need their full path with `.ts`, and types need `import type`. `tsc` checks both.
- `apps/mailer` — the welcome and prompt-of-the-day emails, written in [React Email](https://react.email) (`emails/`) and sent with Nodemailer (`index.tsx`). The web app imports it as `mailer` and bundles it. `pnpm --filter mailer run dev` previews the emails on http://localhost:3002, with each template's `PreviewProps`; `pnpm run dev` starts it too. Style elements inline, because many email clients ignore stylesheets. Sign-in emails are in the web app (`src/auth/sendMagicLink.ts`), and the unsubscribe pages there still use Pug.
  - The logo is `assets/logo.png`, rendered from `assets/logo.html`, which says how. `assets/logo.svg` is the same logo with its lettering as outlines, for use outside email, where SVGs often don't show. Emails and the unsubscribe pages load it from the Cloudflare R2 bucket `journaling-place-assets`, as https://assets.journaling.place/email-logo.png. Upload a changed one under a new name (`wrangler r2 object put journaling-place-assets/<name> --file apps/mailer/assets/logo.png --content-type image/png --remote`), because mail apps cache images. Keep the old ones, and `jp-logo-b.png` on `cdn.journaling.place`: emails already sent link to them.
  - `prompt-of-the-day.ts` sends the "prompt of the day" email to every subscriber and exits. It's the only part that is built. In deployments a Kubernetes CronJob runs it daily from the app's image with the package's `prompt-of-the-day` script (`pulumi/app/stack.ts`), unless `jp:promptOfTheDayEmail` is `false`, as in `staging`. A run is never retried, because that would email everyone again.
- `packages/common` — the Prisma client (`prisma/client.ts`), ids (`ids.ts`) and Better Auth settings that the apps share, and helpers for tests that need a database (`prisma/pgliteTest.ts`; `apps/trpc-server/src/postgresTest.ts` for a real Postgres).
- `packages/env` — every environment variable, with its description and Zod schema, and which app gets which. `env` checks a variable when it's read; `appEnv(app)` checks all of an app's at once. It's one file, because the tools that load it disagree on how TypeScript files import each other.
- `scripts/seed.mjs` — upserts journaling prompts from `data/prompts.json`.
- `scripts/renumber-entries.mjs` — for after a backup was restored (`pulumi/README.md`).

### Request routing
In the browser, the oRPC client (`apps/web/src/services/rpc.ts`) connects by WebSocket to `/orpc` on the page origin, swapping `:3000` for `:3333` locally. oRPC doesn't reconnect by itself, so `rpcConnection.ts` does: calls made while disconnected wait, but one already sent fails, because sending it again could create an entry twice. It counts as disconnected on the browser's `offline` event, when the socket can still look open, and opens a new socket on `online`. In deployments, Caddy routes `/orpc` to `localhost:3333` and everything else to Next.js on 3000 (`caddy/Caddyfile`), serving both on 8080. Caddy and both processes run in the same container, under `pm2-runtime` (`pm2/ecosystem.config.ts`, started by `scripts/start.sh`, the image's `CMD`). `Dockerfile.dev` does the same with each app's `dev` script (`pm2/ecosystem.dev.config.ts`, `scripts/start-dev.sh`), with tini as PID 1 (`init: true` in `docker-compose.dev.yml`) to clean up the processes those scripts leave behind. The ecosystem files are TypeScript, typed by `pm2/ecosystem.types.ts`; pm2 reads only JS or JSON configs, so each has a `.js` shim that `require`s it, and Node strips the types as it loads (no build step). Paths in them are relative to the repo root, where the start scripts run pm2. They pass each app its validated variables from `packages/env` (`env`) and hide the container's others (`filter_env`), so a bad variable stops the container at startup, and an undeclared one never reaches an app. Development doesn't use `pm2-dev`, which would restart `next dev` on every change.

### Auth
[Better Auth](https://www.better-auth.com) with email magic links and **sessions stored in Postgres** (`apps/web/src/auth/auth.ts`). The web app signs users in, and the API server only reads their sessions, so `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` must be the same for both. Every session lookup reloads the user from the database and includes their `salt`. The sign-in page is `apps/web/src/pages/signin.tsx`. Unsubscribe links carry an encrypted token (`apps/mailer/unsubscribeToken.ts`) in the format NextAuth used, so links in emails already sent keep working.

### Encryption and sync
Entries are encrypted in the browser with a key that is derived from the journal password and the user's `salt`. The app reads and writes them in a database on the device (RxDB in IndexedDB), and one tab syncs that with the server's `sync` router. The server only ever has ciphertext, and can't recover a password.

| Where | What |
| --- | --- |
| `apps/web/src/services/crypto.ts`, `keyring.ts` | The keys, and which one is current |
| `apps/web/src/services/sync` | The database, the replication, versions that were set aside |
| `apps/web/src/services/entryEditing.ts`, `autosave.ts`, `unsaved.ts` | From the editor to the database |
| `apps/web/src/services/journal.ts` | The decrypted entries and the search index, in memory |
| `apps/trpc-server/src/sync` | `pull`, `push`, `changes`, `changePassword`, and the key check |

**Breaking one of these loses text, locks someone out, or leaks what they wrote:**

- 🔒 **Never put decrypted text or a password** in IndexedDB, localStorage, a URL, a log or anything that is sent to the server. Decrypted entries are only in memory. Don't log the input of `push` or `changePassword`.
- 🔑 **Whatever writes `User.salt` also writes the key check** (`keyCheckCiphertext` and `keyCheckIv`), **or unsets it**, in the same update. Otherwise the right password is refused. A trigger in the database refuses an update that leaves the old one.
- 🔑 **Never drop or replace a key that something may still be encrypted with.** Whatever stores something encrypted outside `saveEntry` calls `keepKeyStored` afterwards.
- 🔑 **Never accept a password that nothing can check without asking twice**, and never take "couldn't be checked" for "wrong".
- 🔑 **A password change sends every entry**, encrypted again, together with the new salt. Only the session says whose salt it is, never a `pull`.
- 🔑 **Never replace the salt checks with revoking sessions.** Tabs share a session, and one with the old key would go on saving.
- 💾 **Every write to a journal on the server goes through `userWrite`**, or other devices miss it, or it hides another change.
- 💾 **Every write on the device goes through `sync/entries.ts`.** Never `remove()` an entry.
- 💾 **Never replace a text without keeping it** in `setAside`, in the same atomic write. A version that was set aside goes only once its text is stored in an entry or the user has discarded it.
- 💾 **`contentId` changes only with the text**, not with the status or the key.
- 💾 **Never give an editor a save loop of its own**, or let it save over an entry that couldn't be decrypted.
- 👤 **Use `getAccountUser` for whose entries are open, and `getSessionUser` for who is signed in.** They can differ. An expired session isn't a logout: nothing is removed.
- 👤 **Logging out removes nothing until the server has ended the session**, and never removes entries that aren't synced.

### Journal grid (`apps/web/src/components/JournalGrid`)
The Journal and Trash pages show their entries in a TanStack Table **V9** grid. V9's API differs from V8's: use the docs in `node_modules/@tanstack/react-table/skills` (under `apps/web`), which match the installed version. `features.ts` registers only the features, row models and sort functions the grid uses. All rows are sorted and paged in the browser, because the server can't read them. The sort order and page are atoms owned by `urlState.ts`, which keeps them in the URL; never put search text or anything else from an entry there.

### Design (`apps/web/src/styles`)
The app looks like a black pocket notebook: navigation is on the cover, and content is on ivory paper (charcoal in dark mode).

- **Every colour is a token.** `_themes.scss` holds a light and a dark map, which `notebook.scss` turns into CSS variables, with the dark ones under `.dark` on `<html>`. Tailwind's colours point at them (`bg-paper`, `text-ink-muted`), so components need no `dark:` variants. Don't use Tailwind's own palette (`gray-500`) or opacity modifiers (`bg-ink/50`), which don't work with variables. A new token needs a value in both maps, which `themes.test.ts` checks along with the text contrast, and an entry in `tokens` in `tailwind.config.js`.
- **A button that confirms never appears where the one that asks was**, or a double click confirms too. In `UnsavedTextNotice` the button that keeps the text covers that place at any width, and a key that is still held doesn't press it. "Log out" is on the left in a dialog (`LogoutFromDialog`), and "Log out anyway" on the right (`LogoutWarning`). A dialog first focuses the button that changes nothing.
- **SCSS draws the notebook, Tailwind does layout.** `notebook.scss` has the shared classes (`page`, `sheet`, `ribbon-tab`, `btn-primary`, `field`, …). They win over Tailwind utilities that set the same property. `entry.scss` restyles Quill, whose own stylesheet loads later, so its selectors have to be more specific.
- **Three voices.** `font-print` (Neuton) is for prompts, titles and the model's questions, `font-write` (Literata) for what the user wrote, and the system sans for controls. The ribbon's blue is only for the tab beside the current link, the app icon and the elastic band, and red only for errors.
- **Lines in the editor are 32px apart** whatever is in them, so give any new kind of block that `line-height` and no vertical margin.
- **Appearance** (System, Light or Dark) is kept in localStorage by `services/theme.ts`. A small inline script in `_document.tsx` applies it before the first paint, so the page doesn't flash.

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
The production Docker image (`Dockerfile`) runs `pnpm run test` and `pnpm run build` during the build, so failing unit tests break image builds. The tests of the journal writers are among those that need a real Postgres (`test:postgres`): `test-run.yaml` runs them, but the image build and `k8s-deploy.yaml` don't. `k8s-deploy.yaml` builds and pushes the image once, then exports `.turbo` from the same build through the `turbo-cache` stage, so later deploys can reuse unchanged apps' builds. All deploy workflows in `.github/workflows` are `workflow_dispatch` only. The current target is Kubernetes via Pulumi (`k8s-deploy.yaml` + `pulumi/app`, see `pulumi/README.md`; `pulumi/` also has separate `postgres`, `mailpit` and `namespace` projects). Stack config (`Pulumi.<stack>.yaml`, with encrypted secrets) lives in the private submodule `pulumi/stacks`, never in this public repo; see "Stack configuration" in `pulumi/README.md`. Its "Moving to Postgres" says how the data moves, and "After restoring a backup" what has to run before the app may use a restored database.
