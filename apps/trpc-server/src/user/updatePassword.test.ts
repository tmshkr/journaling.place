import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import { type ClientSession, ObjectId } from "mongodb";
import { mockDeep } from "vitest-mock-extended";
import { appRouter } from "../router.ts";
import { prismaMock } from "common/prisma/mock.ts";
import { mongoMock } from "common/mongo/mock.ts";

let testUser: User;
let caller;
const session = mockDeep<ClientSession>();
const userCollection = { updateOne: vi.fn() };
const journalCollection = { bulkWrite: vi.fn(), countDocuments: vi.fn() };

const buffer = (data: number[]) => ({ type: "Buffer", data });
const input = {
  salt: buffer([1, 2, 3]),
  journals: [
    {
      id: new ObjectId().toString(),
      ciphertext: buffer([4, 5]),
      iv: buffer([6, 7]),
    },
  ],
};

beforeAll(async () => {
  testUser = await prismaMock.user.create({
    data: { email: "test@journaling.place" },
  });
  caller = appRouter.createCaller({
    session: { userId: testUser.id, salt: null },
    prisma: prismaMock,
    mongoClient: mongoMock,
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  journalCollection.countDocuments.mockResolvedValue(0);
  mongoMock.startSession.mockReturnValue(session);
  session.withTransaction.mockImplementation(async (fn: any) => fn(session));
  mongoMock.db.mockReturnValue({
    collection: (name: string) =>
      name === "User" ? userCollection : journalCollection,
  } as any);
});

describe("updatePassword", () => {
  it("saves the salt and the journals in one transaction", async () => {
    await expect(caller.user.updatePassword(input)).resolves.toBe("OK");

    expect(session.withTransaction).toHaveBeenCalledTimes(1);
    expect(userCollection.updateOne).toHaveBeenCalledWith(
      { _id: new ObjectId(testUser.id) },
      expect.anything(),
      { session }
    );
    expect(journalCollection.bulkWrite).toHaveBeenCalledWith(
      expect.any(Array),
      { session }
    );
    expect(session.endSession).toHaveBeenCalled();
  });

  it("saves nothing when an entry was not re-encrypted", async () => {
    journalCollection.countDocuments.mockResolvedValue(1);
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(caller.user.updatePassword(input)).rejects.toBeInstanceOf(
      TRPCError
    );
    expect(userCollection.updateOne).not.toHaveBeenCalled();
    expect(journalCollection.bulkWrite).not.toHaveBeenCalled();
  });

  it("fails, rather than reporting success, when a write fails", async () => {
    journalCollection.bulkWrite.mockRejectedValueOnce(new Error("write failed"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(caller.user.updatePassword(input)).rejects.toBeInstanceOf(
      TRPCError
    );
    expect(session.endSession).toHaveBeenCalled();
  });
});
