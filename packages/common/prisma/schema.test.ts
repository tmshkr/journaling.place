import { describe, expect, it } from "vitest";
import { createId } from "../ids.ts";
import { createPgliteTest } from "./pgliteTest.ts";

const { prisma, createUser, insertJournal } = createPgliteTest();

const bytes = (fill: number) => new Uint8Array(12).fill(fill);
const keyCheck = (fill: number) => ({
  keyCheckCiphertext: bytes(fill),
  keyCheckIv: bytes(fill),
});

const NOT_NULL = /null constraint|must not be null|Null constraint/i;

describe("the database", () => {
  it.each([
    ["not hex", "ABC"],
    ["in upper case", "A".repeat(24)],
    ["too long", "a".repeat(25)],
  ])("refuses an id that's %s", async (_, id) => {
    const user = await createUser();
    await expect(createUser({ id })).rejects.toThrow(/User_id_format/);
    await expect(insertJournal(user.id, { id })).rejects.toThrow(
      /Journal_id_format/,
    );
    await expect(
      prisma.prompt.create({ data: { id, text: "Why?" } }),
    ).rejects.toThrow(/Prompt_id_format/);
    const session = { userId: user.id, expiresAt: new Date() };
    await expect(
      prisma.session.create({ data: { ...session, id, token: "token" } }),
    ).rejects.toThrow(/Session_id_format/);
    const account = { userId: user.id, accountId: "1", providerId: "1" };
    await expect(
      prisma.account.create({ data: { ...account, id } }),
    ).rejects.toThrow(/Account_id_format/);
  });

  // Better Auth gives one an id of its own, which is a hash.
  it("takes any id for a verification", async () => {
    const verification = {
      id: "any text",
      identifier: "identifier",
      value: "value",
      expiresAt: new Date(),
    };
    await expect(
      prisma.verification.create({ data: verification }),
    ).resolves.toMatchObject(verification);
  });

  it.each(["syncSeq", "contentId"])(
    "refuses an entry without a %s",
    async (column) => {
      const { id } = await insertJournal((await createUser()).id);
      await expect(
        prisma.$executeRawUnsafe(
          `UPDATE "Journal" SET "${column}" = NULL WHERE id = '${id}'`,
        ),
      ).rejects.toThrow(NOT_NULL);
    },
  );

  it("refuses two entries of one author with the same syncSeq", async () => {
    const [one, other] = [await createUser(), await createUser()];
    await insertJournal(one.id, { syncSeq: 5 });
    await insertJournal(other.id, { syncSeq: 5 });
    await expect(insertJournal(one.id, { syncSeq: 5 })).rejects.toMatchObject({
      code: "P2002",
    });
  });

  it.each([
    ["a ciphertext without an iv", { iv: null }],
    ["an iv without a ciphertext", { ciphertext: null }],
  ])("refuses %s", async (_, fields) => {
    const user = await createUser();
    await expect(insertJournal(user.id, fields)).rejects.toThrow(
      /Journal_text_complete/,
    );
  });

  it.each([
    ["ciphertext", { keyCheckIv: null }],
    ["iv", { keyCheckCiphertext: null }],
  ])("refuses a key check that is only %s", async (_, missing) => {
    await expect(
      createUser({ salt: bytes(1), ...keyCheck(1), ...missing }),
    ).rejects.toThrow(/User_keyCheck_complete/);
  });

  it("refuses a key check without a salt", async () => {
    await expect(createUser({ salt: null, ...keyCheck(1) })).rejects.toThrow(
      /User_keyCheck_needs_salt/,
    );
  });

  // The right password would be refused.
  it("refuses a new salt with the old key check left in place", async () => {
    const { id } = await createUser({ salt: bytes(1), ...keyCheck(1) });
    await expect(
      prisma.user.update({ where: { id }, data: { salt: bytes(2) } }),
    ).rejects.toThrow(/keyCheck/);
    await expect(
      prisma.user.findUniqueOrThrow({ where: { id } }),
    ).resolves.toMatchObject({ salt: bytes(1) });
  });

  it.each([
    ["with a new key check", keyCheck(2)],
    ["with none", { keyCheckCiphertext: null, keyCheckIv: null }],
  ])("allows a new salt %s", async (_, check) => {
    const { id } = await createUser({ salt: bytes(1), ...keyCheck(1) });
    const data = { salt: bytes(2), ...check };
    await expect(
      prisma.user.update({ where: { id }, data }),
    ).resolves.toMatchObject(data);
  });

  it("allows other changes to a user with a key check", async () => {
    const { id } = await createUser({ salt: bytes(1), ...keyCheck(1) });
    await expect(
      prisma.user.update({ where: { id }, data: { syncSeq: 7 } }),
    ).resolves.toMatchObject({ syncSeq: 7 });
  });

  it("refuses to delete a user who has entries", async () => {
    const { id } = await createUser();
    await insertJournal(id);
    await expect(prisma.user.delete({ where: { id } })).rejects.toThrow(
      /Journal_authorId_fkey/,
    );
  });

  it("keeps the entries of a deleted prompt, without a prompt", async () => {
    const prompt = await prisma.prompt.create({
      data: { id: createId(), text: "Why?" },
    });
    const { id } = await insertJournal((await createUser()).id, {
      promptId: prompt.id,
    });
    await prisma.prompt.delete({ where: { id: prompt.id } });
    await expect(
      prisma.journal.findUniqueOrThrow({ where: { id } }),
    ).resolves.toMatchObject({ promptId: null });
  });

  it("deletes a user's sessions and accounts with the user", async () => {
    const { id: userId } = await createUser();
    await prisma.session.create({
      data: { id: createId(), userId, token: "token", expiresAt: new Date() },
    });
    await prisma.account.create({
      data: { id: createId(), userId, accountId: "1", providerId: "1" },
    });
    await prisma.user.delete({ where: { id: userId } });
    await expect(prisma.session.count()).resolves.toBe(0);
    await expect(prisma.account.count()).resolves.toBe(0);
  });

  // It's the device's time of the edit, which acknowledging a push keeps.
  it("leaves updatedAt alone when only an entry's syncSeq changes", async () => {
    const updatedAt = new Date("2026-01-02T03:04:05.678Z");
    const { id } = await insertJournal((await createUser()).id, { updatedAt });
    await expect(
      prisma.journal.update({ where: { id }, data: { syncSeq: 9 } }),
    ).resolves.toMatchObject({ syncSeq: 9, updatedAt });
  });

  it("subscribes a new user to the prompt of the day", async () => {
    const { emailNotifications } = await prisma.user.create({
      data: { id: createId(), email: "new@journaling.place" },
    });
    expect(emailNotifications).toEqual(["prompt_of_the_day"]);
  });
});
