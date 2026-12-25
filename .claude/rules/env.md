# Environment variables

All code reads environment variables through `packages/env`. Never use `process.env` (or
`import.meta.env`, or `dotenv`) anywhere else, including in tests and config files.

```ts
import { env } from "@repo/env";

createTransport(env.EMAIL_SERVER);
```

- Declare `"@repo/env": "workspace:*"` in the workspace's `package.json`. Files outside a
  workspace, such as `pm2/ecosystem.config.ts`, import `packages/env/index.ts` by its relative path.
- `env` is already validated and typed. Don't add fallbacks, casts or "is it set?" checks where it's
  read. Put defaults and rules in the variable's schema.
- `env` checks a variable each time it's read, and throws if it's missing or invalid. Read it when
  it's needed, not while a module loads: images are built without secrets.
- It's for server code only. Never use it in code that runs in the browser, where nothing is set.
- In tests, set variables with `vi.stubEnv` and undo it with `vi.unstubAllEnvs`.

## Adding or changing a variable

1. Declare it in `variables` in `packages/env/index.ts`, with a Zod schema and a `.describe()` that
   says what it does. Give each check a message that doesn't repeat the value, which can be a secret.
2. Add it to every app in `apps` that needs it, even if only a library reads it. Under pm2 an app
   sees no other variables.
3. Set it where it's needed: `docker-compose.dev.yml`, `docker-compose.test.yml`,
   `pulumi/app/stack.ts`, the workflows in `.github/workflows`, and `.env.example`.

A script or app that pm2 doesn't start calls `appEnv("<app>")` first, to report everything that's
wrong at once.

## Exceptions

Only these may use `process.env`:

- `packages/env` itself.
- `scripts/turbo-sha.mjs`, `scripts/tag-image.mjs` and `scripts/github/deployment.js`, which run in CI
  without the repo's dependencies.
- `packages/aws/cdk` and `pulumi/`, which are separate npm projects.

To check: `git grep -n 'process\.env'` should list nothing else in code.
