import { ORPCError } from "@orpc/server";
import type { JournalStatus } from "@prisma/client";
import {
  type Binary,
  type ClientSession,
  type Collection,
  type MongoClient,
  ObjectId,
} from "mongodb";

// The documents as Prisma stores them, for writes with the driver. Fields that
// are optional here but not in the schema may be missing from older documents.
export interface UserDocument {
  _id: ObjectId;
  email: string;
  emailNotifications?: string[];
  salt?: Binary | null;
  syncSeq?: number;
  legacyWritesBlocked?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface JournalDocument {
  _id: ObjectId;
  authorId: ObjectId;
  promptId?: ObjectId | null;
  ciphertext?: Binary | null;
  iv?: Binary | null;
  status: JournalStatus;
  trashedAt?: Date;
  version?: number;
  syncSeq?: number;
  contentId?: string;
  stampedIv?: Binary;
  stampedStatus?: JournalStatus;
  createdAt: Date;
  updatedAt: Date;
}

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
 * Writes to a user's journal in one transaction, if the writer's key is still
 * good. `"legacy"` is for clients that don't send their salt.
 *
 * `write` is run again if the transaction has to be retried.
 */
export function userWrite<T>(
  mongoClient: MongoClient,
  userId: string,
  key: { salt: string } | "legacy",
  write: (tx: UserTransaction) => Promise<T>,
): Promise<T> {
  return inUserSequence(mongoClient, userId, async (tx) => {
    checkKey(tx.user, key);
    return write(tx);
  });
}

/**
 * The same transaction without the check of the key, for writes that don't
 * change an entry's text. One user's transactions commit in the order of the
 * numbers they take, so no reader sees a number before all the lower ones.
 */
export async function inUserSequence<T>(
  mongoClient: MongoClient,
  userId: string,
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

function checkKey(user: UserDocument, key: { salt: string } | "legacy") {
  if (key === "legacy") {
    if (user.legacyWritesBlocked) throw new ORPCError("UNAUTHORIZED");
    return;
  }
  const salt = Buffer.from(key.salt, "base64");
  if (!user.salt || !salt.equals(user.salt.buffer)) {
    throw new ORPCError("CONFLICT", { data: { reason: "STALE_KEY" } });
  }
}
