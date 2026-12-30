import { PrismaPg } from "@prisma/adapter-pg";
import { env } from "@repo/env";
import { PrismaClient } from "./generated/client.ts";

/**
 * A client for the Postgres database at `url`. It connects with its first query,
 * and only then calls `url`, if that's a function.
 */
export function createPrismaClient({
  url,
}: {
  url: string | (() => string);
}): PrismaClient {
  const connect = () =>
    new PrismaPg({
      connectionString: typeof url === "string" ? url : url(),
      options: [
        // The adapter takes every time for UTC, whatever offset the server sends
        // with it, so times would be wrong if the server's default were another.
        "-c TimeZone=UTC",
        // If this process vanishes during a write, Postgres would keep the user
        // locked. Longer than any transaction may take (`userWrite`).
        "-c idle_in_transaction_session_timeout=150s",
      ].join(" "),
    }).connect();

  return new PrismaClient({
    adapter: {
      provider: "postgres",
      adapterName: "@prisma/adapter-pg",
      connect,
    },
  });
}

/** The app's database. Images are built without its address. */
export const prisma = createPrismaClient({ url: () => env.DATABASE_URL });
