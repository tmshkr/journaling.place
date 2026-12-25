# journaling.place

Journaling Place is an end-to-end encrypted journaling app.

You can use it at https://journaling.place or self-host.

## Getting Started

### Local development with Docker

Install Docker with Compose and [pnpm](https://pnpm.io/installation).
Docker starts the app, a MongoDB replica set, and Mailpit.

1. Create `.env.docker` in the repository root with these three variables.
   Run `openssl rand -hex 32` twice and use a different result for each secret.

   ```dotenv
   BETTER_AUTH_SECRET=<first result>
   EMAIL_SECRET=<second result>
   EMAIL_FROM=hello@example.com
   ```

2. From the repository root, start the stack:

   ```bash
   pnpm run docker:dev
   ```

3. Open [Journaling Place](http://localhost:8080) and request a sign-in link.
   Find it in [Mailpit](http://localhost:8025), which captures outgoing email.

> [!NOTE]
> If you set `TEST_USER_EMAIL`, sign-in links for that address go to MongoDB’s
> `testing` collection instead (used in e2e tests).

> [!TIP]
> After changing dependencies, rebuild the image and refresh the `node_modules` volumes:
>
> ```bash
> pnpm run docker:dev --build -V
> ```
