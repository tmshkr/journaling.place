# journaling.place

Journaling Place is an end-to-end encrypted journaling app.

You can use it at https://journaling.place or self-host.

## Getting Started

### Local development with Docker

Install Docker with Compose and [pnpm](https://pnpm.io/installation).
Docker starts the app, a MongoDB replica set, and Mailpit.

1. From the repository root, copy the example environment file.

   ```bash
   cp .env.example .env.docker
   ```

2. In `.env.docker`, fill in `EMAIL_SECRET`, `MONGO_PASSWORD`, and
   `BETTER_AUTH_SECRET`. Run `openssl rand -hex 32` separately for each one.
   Leave the other settings as they are.

   If you already have a MongoDB data volume, use its existing root password
   for `MONGO_PASSWORD`. MongoDB only sets it when it initializes the volume.

3. Start the stack.

   ```bash
   pnpm run docker:dev:up
   ```

4. Open http://localhost:8080 and request a sign-in link.
   Find it in Mailpit at http://localhost:8025, which captures outgoing email.

> [!NOTE]
> If you set `TEST_USER_EMAIL`, sign-in links for that address go to MongoDB’s
> `testing` collection instead (used in e2e tests).

> [!TIP]
> After changing dependencies, rebuild the image and refresh the `node_modules` volumes:
>
> ```bash
> pnpm run docker:dev:up --build -V
> ```
