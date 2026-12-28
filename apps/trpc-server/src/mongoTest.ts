import { randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { env } from "@repo/env";
import { Binary, MongoClient, ObjectId } from "mongodb";
import { afterAll } from "vitest";
import type { JournalDocument, UserDocument } from "./sync/userWrite.ts";
import { createTestClient } from "./testClient.ts";

/**
 * A new database for one test file, dropped after its tests. For tests only.
 *
 * Documents are inserted without the fields that userWrite and its callers add,
 * like those written before there were any.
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

  return {
    mongoClient,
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

    async insertJournal(
      authorId: ObjectId,
      fields: Partial<JournalDocument> = {},
    ) {
      const journal: JournalDocument = {
        _id: new ObjectId(),
        authorId,
        ciphertext: new Binary(randomBytes(16)),
        iv: new Binary(randomBytes(12)),
        status: "ACTIVE",
        createdAt: new Date(),
        updatedAt: new Date(),
        ...fields,
      };
      await journals.insertOne(journal);
      return journal;
    },

    /**
     * Calls the procedures as `user`, connected with their current salt.
     * `afterAuthorize` runs once a call is authorized, before its handler.
     */
    createClient(user: UserDocument, afterAuthorize?: () => Promise<unknown>) {
      // All that authorizing reads with Prisma.
      const interrupted = {
        user: {
          async findUniqueOrThrow(args: { where: { id: string } }) {
            const found = await prisma.user.findUniqueOrThrow(args);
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
