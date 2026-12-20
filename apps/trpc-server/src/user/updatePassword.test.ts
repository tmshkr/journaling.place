import { User } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import { ClientSession, ObjectId } from "mongodb";
import { mockDeep } from "jest-mock-extended";
import { appRouter } from "../router";
import { prismaMock } from "common/prisma/mock";
import { mongoMock } from "common/mongo/mock";

let testUser: User;
let caller;
const session = mockDeep<ClientSession>();
const userCollection = { updateOne: jest.fn() };
const journalCollection = { bulkWrite: jest.fn() };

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
    token: { sub: testUser.id, user: { salt: { data: null } } },
    prisma: prismaMock,
    mongoClient: mongoMock,
  });
});

beforeEach(() => {
  jest.clearAllMocks();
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

  it("fails, rather than reporting success, when a write fails", async () => {
    journalCollection.bulkWrite.mockRejectedValueOnce(new Error("write failed"));
    jest.spyOn(console, "error").mockImplementation(() => {});

    await expect(caller.user.updatePassword(input)).rejects.toBeInstanceOf(
      TRPCError
    );
    expect(session.endSession).toHaveBeenCalled();
  });
});
