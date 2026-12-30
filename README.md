# journaling.place

Journaling Place is an end-to-end encrypted journaling app.

You can use it at https://journaling.place or self-host.

## Getting Started

### Local development with Docker

Install Docker with Compose and [pnpm](https://pnpm.io/installation).
Docker starts the app, Postgres, and Mailpit.

1. Start the stack from the repository root.

   ```bash
   pnpm run docker:dev:up
   ```

2. Open http://localhost:8080 and request a sign-in link.
   Find it in Mailpit at http://localhost:8025, which captures outgoing email.

The settings come from `.env.example`. To change them, copy it to `.env.docker`,
which is used instead when it exists:

```bash
cp .env.example .env.docker
```

Postgres only sets the password (`POSTGRES_PASSWORD`) when it creates its data
volume, so keep the one that you started with.

> [!NOTE]
> If you set `TEST_USER_EMAIL`, sign-in links for that address go to the
> `TestSignInLink` table instead (used in e2e tests).

> [!TIP]
> After changing dependencies, rebuild the image and refresh the `node_modules` volumes:
>
> ```bash
> pnpm run docker:dev:up --build -V
> ```
