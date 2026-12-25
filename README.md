# journaling.place

Journaling Place is an end-to-end encrypted journaling app.

You can use it at https://journaling.place or self-host.

## Getting Started

### Local development with Docker

Install Docker with Compose and [pnpm](https://pnpm.io/installation).
Docker starts the app, a MongoDB replica set, and Mailpit.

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

If you already have a MongoDB data volume, set `MONGO_PASSWORD` there to its
existing root password. MongoDB only sets it when it initializes the volume.

> [!NOTE]
> If you set `TEST_USER_EMAIL`, sign-in links for that address go to MongoDB’s
> `testing` collection instead (used in e2e tests).

> [!TIP]
> After changing dependencies, rebuild the image and refresh the `node_modules` volumes:
>
> ```bash
> pnpm run docker:dev:up --build -V
> ```
