import { User } from "@prisma/client";
import { appRouter } from "./router";
import { prismaMock } from "common/prisma/mock";
import { mongoMock } from "common/mongo/mock";

let testUser: User;

const getTestJournals = (session: any) =>
  appRouter
    .createCaller({ session, prisma: prismaMock, mongoClient: mongoMock })
    .journal.getTestJournals();

beforeEach(async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  prismaMock.journal.findMany.mockResolvedValue([]);
  testUser = await prismaMock.user.create({
    data: { email: "test@journaling.place" },
  });
  testUser.salt = Buffer.from([1, 2, 3]);
});

describe("authorizedProcedure", () => {
  it("accepts a session with the user's current salt", async () => {
    await expect(
      getTestJournals({ userId: testUser.id, salt: Buffer.from([1, 2, 3]) })
    ).resolves.toEqual([]);
  });

  it("accepts a new user, who has no salt yet", async () => {
    testUser.salt = null;
    await expect(
      getTestJournals({ userId: testUser.id, salt: null })
    ).resolves.toEqual([]);
  });

  it.each([
    ["different", Buffer.from([1, 2, 4])],
    ["longer", Buffer.from([1, 2, 3, 4])],
    ["missing", null],
  ])("rejects a session whose salt is %s", async (_, salt) => {
    await expect(
      getTestJournals({ userId: testUser.id, salt })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("rejects a client that isn't signed in", async () => {
    await expect(getTestJournals(null)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });
});
