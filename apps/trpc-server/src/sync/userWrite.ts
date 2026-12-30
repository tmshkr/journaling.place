import { ORPCError } from "@orpc/server";
import {
  type ClientSession,
  type Collection,
  type MongoClient,
  ObjectId,
} from "mongodb";
import type { JournalDocument, UserDocument } from "./documents.ts";

export interface UserTransaction {
  /** Pass it to every read and write, or it isn't part of the transaction. */
  session: ClientSession;
  journals: Collection<JournalDocument>;
  users: Collection<UserDocument>;
  /** As it was before this transaction. */
  user: UserDocument;
  /** The next number in the user's sequence, for one entry that is written. */
  nextSeq(): number;
}

/**
 * Writes to a user's journal in one transaction, if `salt`, in base64, is still
 * the one of the user's key. One user's transactions commit in the order of the
 * numbers they take, so no reader sees a number before all the lower ones.
 *
 * `write` is run again if the transaction has to be retried.
 */
export async function userWrite<T>(
  mongoClient: MongoClient,
  userId: string,
  salt: string,
  write: (tx: UserTransaction) => Promise<T>,
): Promise<T> {
  const db = mongoClient.db();
  const users = db.collection<UserDocument>("User");
  const journals = db.collection<JournalDocument>("Journal");
  const filter = { _id: new ObjectId(userId) };

  const session = mongoClient.startSession();
  try {
    return await session.withTransaction(async () => {
      // Has to come first: it locks the user until the transaction ends, and
      // another write for them fails here and is retried.
      const user = await users.findOneAndUpdate(
        filter,
        { $inc: { syncSeq: 1 } },
        { session, returnDocument: "before" },
      );
      if (!user) throw new Error(`No user ${userId}`);

      checkSalt(user, salt);

      let seq = user.syncSeq ?? 0;
      const nextSeq = () => ++seq;
      const result = await write({ session, journals, users, user, nextSeq });

      await users.updateOne(filter, { $set: { syncSeq: seq } }, { session });
      return result;
    });
  } finally {
    await session.endSession();
  }
}

// Checked in the transaction, so that no write gets past a password change.
function checkSalt(user: UserDocument, salt: string) {
  const current = user.salt && Buffer.from(user.salt.buffer);
  if (!current?.equals(Buffer.from(salt, "base64"))) {
    throw new ORPCError("CONFLICT", { data: { reason: "STALE_KEY" } });
  }
}
