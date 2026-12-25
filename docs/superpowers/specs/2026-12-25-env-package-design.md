# packages/env: design and plan

Approved 2026-12-25.

**Why:** a missing or wrong environment variable should stop an app at startup with a clear message,
not break a request later. Every variable should be described in one place.

## Design

- `packages/env` defines each variable once, with a Zod type and a description. `apps` lists the
  variables each app gets.
- Code reads the typed `env` object. Each read is validated, and nothing is validated on import,
  because images are built without secrets. A blank value counts as unset, because Compose passes
  optional variables as `""`.
- The pm2 configs call `appEnv(app)`, which validates all of an app's variables and returns them for
  pm2's `env` key. pm2 would also pass on the rest of the container's environment, so each app sets
  `filter_env: true`.
- Errors list every bad variable with its description, and never its value.
- Secrets only have to be non-empty: a minimum length could reject one already in production.
- Libraries read some variables themselves (Better Auth, Prisma), so `apps` lists those too.

**Not covered:** the CI scripts that run without dependencies installed (`scripts/turbo-sha.mjs`,
`scripts/tag-image.mjs`, `scripts/github/deployment.js`), and `packages/aws/cdk` and `pulumi/`, which
are separate npm projects.

**Alternatives:** leaving out `filter_env` is safer if a variable was missed, but undeclared ones
would go unnoticed. One schema per app, parsed as a whole, doesn't suit `common` and `mailer`, which
run inside several apps.

## Plan

1. `packages/env/index.ts` and its tests: reading, blank values, errors, `appEnv`.
2. pm2 configs: `env: appEnv(...)` and `filter_env: true`.
3. Move `apps/web`, `apps/trpc-server`, `apps/prompt-of-the-day`, `common`, `mailer` and `e2e` over.
4. Copy the package and Zod into the production image; install it in the e2e workflows.
5. `.claude/rules/env.md`, `CLAUDE.md`, `README.md`.
6. Check: tests, type checks, builds, and both Docker stacks, including a start with a bad variable.
