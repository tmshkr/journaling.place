import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JournalStatus } from "@prisma/client";
import type { User } from "@prisma/client";
import { prismaMock, db as mockDB } from "common/prisma/mock.ts";
import { createTestClient } from "../testClient.ts";

let testUser: User;
let client: ReturnType<typeof createTestClient>;

beforeAll(async () => {
  testUser = await prismaMock.user.create({
    data: { email: "test@journaling.place" },
  });

  client = createTestClient({ userId: testUser.id, salt: testUser.salt });
});

describe("updateJournalStatus", () => {
  it("should not allow a journal to be updated when it is DELETED", async () => {
    const testJournal = await prismaMock.journal.create({
      data: { authorId: testUser.id, status: JournalStatus.DELETED },
    });

    await expect(
      client.journal.updateJournalStatus({
        id: testJournal.id,
        status: JournalStatus.ACTIVE,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Cannot update deleted journal",
    });
  });

  it("should not allow a journal to be deleted when it is ACTIVE", async () => {
    const testJournal = await prismaMock.journal.create({
      data: { authorId: testUser.id, status: JournalStatus.ACTIVE },
    });

    await expect(
      client.journal.updateJournalStatus({
        id: testJournal.id,
        status: JournalStatus.DELETED,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Cannot delete active journal",
    });
  });

  it("should be able to move an ACTIVE journal into TRASHED status", async () => {
    const testJournal = await prismaMock.journal.create({
      data: { authorId: testUser.id, status: JournalStatus.ACTIVE },
    });

    const updatedJournal = await client.journal.updateJournalStatus({
      id: testJournal.id,
      status: JournalStatus.TRASHED,
    });
    expect(updatedJournal.id).toBe(testJournal.id);
    expect(updatedJournal.status).toBe(JournalStatus.TRASHED);
  });

  it("should be able to move a TRASHED journal into DELETED status", async () => {
    const testJournal = await prismaMock.journal.create({
      data: { authorId: testUser.id, status: JournalStatus.TRASHED },
    });

    const updatedJournal = await client.journal.updateJournalStatus({
      id: testJournal.id,
      status: JournalStatus.DELETED,
    });
    expect(updatedJournal.id).toBe(testJournal.id);
    expect(updatedJournal.status).toBe(JournalStatus.DELETED);
  });
});

afterAll(() => {
  mockDB.reset();
});
