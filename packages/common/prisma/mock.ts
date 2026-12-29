import { vi } from "vitest";
import {
  type Journal,
  JournalStatus,
  type PrismaClient,
  type User,
} from "@prisma/client";
import { mockDeep } from "vitest-mock-extended";
import { ObjectId } from "mongodb";

export const prismaMock = mockDeep<PrismaClient>();

vi.mock("./client.ts", () => ({
  prisma: prismaMock,
}));

export const db: {
  users: { [id: string]: User };
  journals: { [id_authorId: string]: Journal };
  reset(): void;
} = {
  users: {},
  journals: {},
  reset() {
    for (const key of Object.keys(this)) {
      if (typeof this[key] === "object") {
        this[key] = {};
      }
    }
  },
};

prismaMock.user.create.mockImplementation((args): any => {
  const { data } = args!;
  const user: User = {
    id: new ObjectId().toString(),
    name: null,
    image: null,
    isEmailVerified: true,
    emailVerified: null,
    salt: null,
    keyCheck: null,
    syncSeq: 0,
    legacyWritesBlocked: false,
    email: data!.email,
    emailNotifications: ["prompt_of_the_day"],
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  db.users[user.id] = user;
  return user;
});

prismaMock.user.findUniqueOrThrow.mockImplementation((args): any => {
  const { where } = args!;
  if (!where?.id) throw new Error("Only ID lookup supported");
  const user = db.users[where.id];
  if (!user) throw new Error("Not found");
  return user;
});

prismaMock.user.findUnique.mockImplementation((args): any => {
  const { where } = args!;
  if (!where?.id) throw new Error("Only ID lookup supported");
  return db.users[where.id] ?? null;
});

prismaMock.journal.create.mockImplementation((args): any => {
  const { data } = args!;
  const journal: Journal = {
    id: new ObjectId().toString(),
    authorId: data!.authorId!,
    promptId: data!.promptId || null,
    ciphertext: data!.ciphertext || null,
    iv: data!.iv || null,
    status: data!.status || JournalStatus.ACTIVE,
    trashedAt: null,
    version: 0,
    syncSeq: null,
    contentId: null,
    stampedIv: null,
    stampedStatus: null,
    writtenAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const key = `${journal.id}_${journal.authorId}`;
  db.journals[key] = journal;
  return journal;
});
