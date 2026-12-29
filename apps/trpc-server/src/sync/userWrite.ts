import { ORPCError } from "@orpc/server";
import type { JournalStatus } from "@prisma/client";
import {
  type Binary,
  type ClientSession,
  type Collection,
  type MongoClient,
  ObjectId,
} from "mongodb";
import { numberEntries } from "./numbering.ts";

// The documents as Prisma stores them, for writes with the driver. Fields that
// are optional here but not in the schema may be missing from older documents.
export interface KeyCheckDocument {
  ciphertext: Binary;
  iv: Binary;
}

export interface UserDocument {
  _id: ObjectId;
  email: string;
  emailNotifications?: string[];
  /** Whatever writes it also has to write or remove `keyCheck`. */
  salt?: Binary | null;
  /** Made with the key for `salt`. */
  keyCheck?: KeyCheckDocument | null;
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
  writtenAt?: Date;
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
 * The key a writer encrypted with: its salt in base64, or, for a client that
 * doesn't send one, the salt the user had when the call was authorized.
 */
export type WriterKey = { salt: string } | { legacySalt: Buffer | null };

/**
 * Writes to a user's journal in one transaction, if the writer's key is still
 * good. Entries that older code wrote are numbered first, so that `write` sees
 * their current `contentId` and can't write over a change no one has pulled.
 *
 * `write` is run again if the transaction has to be retried.
 */
export function userWrite<T>(
  mongoClient: MongoClient,
  userId: string,
  key: WriterKey,
  write: (tx: UserTransaction) => Promise<T>,
): Promise<T> {
  return inUserSequence(mongoClient, userId, async (tx) => {
    checkKey(tx.user, key);
    await numberEntries(tx);
    return write(tx);
  });
}

/**
 * The transaction of userWrite without its check of the key and without
 * numbering the entries that older code wrote. It's only for stampJournals,
 * which does that numbering: every other write, changes of status included,
 * uses userWrite. Without the numbering, a write could hide that older code had
 * changed an entry's text, and that text could then be silently overwritten.
 *
 * One user's transactions commit in the order of the numbers they take, so no
 * reader sees a number before all the lower ones.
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

// Checked in the transaction, so that no write gets past a password change.
function checkKey(user: UserDocument, key: WriterKey) {
  const current = user.salt ? Buffer.from(user.salt.buffer) : null;

  if ("legacySalt" in key) {
    const unchanged =
      current && key.legacySalt
        ? current.equals(key.legacySalt)
        : current === key.legacySalt;
    // The same error as when authorizing finds the salt has changed.
    if (user.legacyWritesBlocked || !unchanged) {
      throw new ORPCError("UNAUTHORIZED");
    }
    return;
  }
  if (!current?.equals(Buffer.from(key.salt, "base64"))) {
    throw new ORPCError("CONFLICT", { data: { reason: "STALE_KEY" } });
  }
}
