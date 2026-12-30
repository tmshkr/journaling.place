import { randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "common/prisma/generated/client.ts";
import { env } from "@repo/env";
import { Binary, MongoClient, ObjectId } from "mongodb";
import { afterAll } from "vitest";
import type { JournalDocument, UserDocument } from "./sync/documents.ts";
import { createTestClient } from "./testClient.ts";

/**
 * A new database for one test file, dropped after its tests. For tests only.
 */
export function createMongoTest() {
  const url = new URL(env.TEST_MONGO_URI);
  url.pathname = `/jp-test-${randomUUID().slice(0, 8)}`;
  const mongoClient = new MongoClient(url.href);
  const prisma = new PrismaClient({ datasourceUrl: url.href });
  const users = mongoClient.db().collection<UserDocument>("User");
  const journals = mongoClient.db().collection<JournalDocument>("Journal");

  afterAll(async () => {
    await mongoClient.db().dropDatabase();
    await Promise.all([mongoClient.close(), prisma.$disconnect()]);
  });

  /** Inserts an entry with the user's next number, without a userWrite. */
  async function insertJournal(
    authorId: ObjectId,
    fields: Partial<JournalDocument> = {},
  ) {
    const user = await users.findOneAndUpdate(
      { _id: authorId },
      { $inc: { syncSeq: 1 } },
      { returnDocument: "after" },
    );
    const journal: JournalDocument = {
      _id: new ObjectId(),
      authorId,
      ciphertext: new Binary(randomBytes(16)),
      iv: new Binary(randomBytes(12)),
      status: "ACTIVE",
      createdAt: new Date(),
      updatedAt: new Date(),
      version: 1,
      syncSeq: user!.syncSeq,
      contentId: randomUUID(),
      ...fields,
    };
    await journals.insertOne(journal);
    return journal;
  }

  return {
    mongoClient,
    prisma,
    users,
    journals,

    async createUser(fields: Partial<UserDocument> = {}) {
      const user: UserDocument = {
        _id: new ObjectId(),
        email: `${randomUUID()}@journaling.place`,
        emailNotifications: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        ...fields,
      };
      await users.insertOne(user);
      return user;
    },

    insertJournal,

    /**
     * Calls the procedures as `user`, connected with their current salt.
     * `afterAuthorize` runs once a call is authorized, before its handler.
     */
    createClient(user: UserDocument, afterAuthorize?: () => Promise<unknown>) {
      // All that authorizing reads with Prisma.
      const interrupted = {
        user: {
          async findUnique(args: { where: { id: string } }) {
            const found = await prisma.user.findUnique(args);
            await afterAuthorize!();
            return found;
          },
        },
      } as unknown as PrismaClient;
      return createTestClient(
        {
          userId: user._id.toString(),
          salt: user.salt ? Buffer.from(user.salt.buffer) : null,
        },
        { prisma: afterAuthorize ? interrupted : prisma, mongoClient },
      );
    },
  };
}

/** Saves a new entry with `sync.push`, and returns its id. */
export async function pushEntry(
  client: ReturnType<typeof createTestClient>,
  salt: Buffer,
) {
  const id = new ObjectId().toHexString();
  const now = new Date().toISOString();
  await client.sync.push({
    salt: salt.toString("base64"),
    rows: [
      {
        entry: {
          id,
          contentId: randomUUID(),
          status: "ACTIVE",
          ciphertext: Buffer.from("text").toString("base64"),
          iv: Buffer.alloc(12).toString("base64"),
          salt: salt.toString("base64"),
          prompt: null,
          version: 0,
          trashedAt: null,
          createdAt: now,
          updatedAt: now,
        },
        base: null,
      },
    ],
  });
  return id;
}
