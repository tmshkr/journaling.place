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

const createJournal = (status: JournalStatus) =>
  prismaMock.journal.create({ data: { authorId: testUser.id, status } });

const save = (id: string) =>
  client.journal.updateJournal({
    id,
    ciphertext: Buffer.from("text").toJSON(),
    iv: Buffer.from("iv").toJSON(),
  });

const savedText = (id: string) =>
  mockDB.journals[`${id}_${testUser.id}`].ciphertext?.toString();

describe("updateJournal", () => {
  it.each([JournalStatus.ACTIVE, JournalStatus.TRASHED])(
    "saves an entry that is %s",
    async (status) => {
      const { id } = await createJournal(status);
      await save(id);
      expect(savedText(id)).toBe("text");
    },
  );

  it("doesn't put text back into a deleted entry", async () => {
    const { id } = await createJournal(JournalStatus.DELETED);
    await expect(save(id)).rejects.toThrow();
    expect(savedText(id)).toBeUndefined();
  });
});

afterAll(() => {
  mockDB.reset();
});
