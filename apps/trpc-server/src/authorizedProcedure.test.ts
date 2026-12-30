import { beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "common/prisma/generated/client.ts";
import { prismaMock } from "common/prisma/mock.ts";
import { createTestClient } from "./testClient.ts";

let testUser: User;

const getTestJournals = (session: any) =>
  createTestClient(session).journal.getTestJournals();

const validSession = () => ({
  userId: testUser.id,
  salt: Buffer.from([1, 2, 3]),
});

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  prismaMock.journal.findMany.mockResolvedValue([]);
  testUser = await prismaMock.user.create({
    data: { email: "test@journaling.place" },
  });
  testUser.salt = Buffer.from([1, 2, 3]);
});

describe("authorizedProcedure", () => {
  it("accepts a session with the user's current salt", async () => {
    await expect(getTestJournals(validSession())).resolves.toEqual([]);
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

  it("rejects a client whose user no longer exists", async () => {
    await expect(
      getTestJournals({ userId: "missing", salt: null })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("passes on a handler's own error", async () => {
    prismaMock.journal.findMany.mockRejectedValue(
      new Error("database is down")
    );
    await expect(getTestJournals(validSession())).rejects.toThrow(
      "database is down"
    );
  });

  it("rejects invalid input", async () => {
    await expect(
      createTestClient(validSession()).user.setSalt({ salt: 5 } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

// The sync procedures check the key themselves, where it matters.
describe("the sync router", () => {
  const watch = (session: any) => createTestClient(session).sync.changes();

  it("accepts a session with an old salt", async () => {
    await expect(
      watch({ userId: testUser.id, salt: Buffer.from([1, 2, 4]) })
    ).resolves.toBeDefined();
  });

  it.each([
    ["a client that isn't signed in", () => null],
    [
      "a client whose user no longer exists",
      () => ({ userId: "missing", salt: null }),
    ],
  ])("rejects %s", async (_, session) => {
    await expect(watch(session())).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  // UNAUTHORIZED would tell the client that it has to sign in again.
  it("doesn't call a database failure unauthorized", async () => {
    prismaMock.user.findUnique.mockRejectedValueOnce(
      new Error("database is down")
    );
    await expect(watch(validSession())).rejects.toThrow("database is down");
  });
});
