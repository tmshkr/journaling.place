import { ORPCError } from "@orpc/server";
import type {
  Prisma,
  PrismaClient,
  User,
} from "common/prisma/generated/client.ts";

/** The channel that tells of each write, with the user's id as payload. */
export const ENTRIES_CHANGED = "entries_changed";

/**
 * In ms. It includes the wait for the user's earlier writes, for which Prisma's
 * own 5 seconds, and its 2 seconds to get a connection, would be too short.
 */
const DEFAULT_TIMEOUT_MS = 30_000;

export interface UserTransaction {
  /** Use it for every read and write, or it isn't part of the transaction. */
  tx: Prisma.TransactionClient;
  /** As it was before this transaction. */
  user: Pick<User, "id" | "salt" | "syncSeq">;
  /** The next number in the user's sequence, for one entry that is written. */
  nextSeq(): number;
}

/**
 * Writes to a user's journal in one transaction, if `salt` is still the one of
 * the user's key. One user's transactions run one after another, so they commit
 * in the order of the numbers they take, and no reader sees a number before all
 * the lower ones.
 *
 * @param options.salt - Of the writer's key, in base64.
 * @param options.timeout - In ms, after which the transaction is rolled back.
 * @throws {ORPCError} CONFLICT with the reason STALE_KEY for another salt.
 */
export async function userWrite<T>({
  prisma,
  userId,
  salt,
  timeout = DEFAULT_TIMEOUT_MS,
  write,
}: {
  prisma: PrismaClient;
  userId: string;
  salt: string;
  timeout?: number;
  write: (transaction: UserTransaction) => Promise<T>;
}): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      // Has to come first, and be one statement: it locks the user until the
      // transaction ends, and another write for them waits here.
      const [user] = await tx.$queryRaw<UserTransaction["user"][]>`
        UPDATE "User" SET "syncSeq" = "syncSeq" + 1 WHERE id = ${userId}
        RETURNING old.id, old.salt, old."syncSeq"`;
      if (!user) throw new Error(`No user ${userId}`);

      checkSalt(user, salt);

      let seq = user.syncSeq;
      const nextSeq = () => ++seq;
      const result = await write({ tx, user, nextSeq });

      await tx.$executeRaw`
        UPDATE "User" SET "syncSeq" = ${seq} WHERE id = ${userId}`;
      // Postgres sends it once the transaction is committed, and only then. Also
      // without a new number, because a password change may have none.
      await tx.$executeRaw`SELECT pg_notify(${ENTRIES_CHANGED}, ${userId})`;
      return result;
    },
    { timeout, maxWait: DEFAULT_TIMEOUT_MS },
  );
}

// Checked in the transaction, so that no write gets past a password change.
function checkSalt(user: UserTransaction["user"], salt: string) {
  const current = user.salt && Buffer.from(user.salt);
  if (!current?.equals(Buffer.from(salt, "base64"))) {
    throw new ORPCError("CONFLICT", { data: { reason: "STALE_KEY" } });
  }
}
