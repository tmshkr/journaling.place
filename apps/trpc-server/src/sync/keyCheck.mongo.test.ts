import { Binary } from "mongodb";
import { describe, expect, it } from "vitest";
import { createMongoTest } from "../mongoTest.ts";
import type { UserDocument } from "./userWrite.ts";

const { users, createUser, createClient } = createMongoTest();

const base64 = (length: number, fill: number) =>
  Buffer.alloc(length, fill).toString("base64");
const binary = (text: string) => new Binary(Buffer.from(text, "base64"));

const salt = base64(16, 1);
const newSalt = base64(16, 2);
const checkOf = (fill: number) => ({
  ciphertext: base64(32, fill),
  iv: base64(12, fill),
});
/** A check as the database has it. */
const stored = (fill: number) => ({
  ciphertext: binary(checkOf(fill).ciphertext),
  iv: binary(checkOf(fill).iv),
});

const find = async ({ _id }: UserDocument) => (await users.findOne({ _id }))!;
const staleKey = { code: "CONFLICT", data: { reason: "STALE_KEY" } };

describe("sync.getKeyCheck", () => {
  it("returns the check with the user's salt", async () => {
    const user = await createUser({
      salt: binary(salt),
      keyCheck: stored(3),
    });
    await expect(createClient(user).sync.getKeyCheck()).resolves.toEqual({
      salt,
      keyCheck: checkOf(3),
    });
  });

  it.each([
    ["missing", {}],
    ["null, as Prisma can store it", { keyCheck: null }],
  ])("returns only the salt if the check is %s", async (_, fields) => {
    const user = await createUser({ salt: binary(salt), ...fields });
    await expect(createClient(user).sync.getKeyCheck()).resolves.toEqual({
      salt,
      keyCheck: null,
    });
  });

  // As this branch stored it at first, in test databases.
  it("copes with a check that has its salt too", async () => {
    const keyCheck = { salt: binary(newSalt), ...stored(3) };
    const user = await createUser({ salt: binary(salt), keyCheck });
    await expect(createClient(user).sync.getKeyCheck()).resolves.toEqual({
      salt,
      keyCheck: checkOf(3),
    });
  });

  it("returns neither for a user who has no salt yet", async () => {
    const user = await createUser();
    await expect(createClient(user).sync.getKeyCheck()).resolves.toEqual({
      salt: null,
      keyCheck: null,
    });
  });

  // Or that device couldn't find out that it has to ask for the new password.
  it("tells a client that connected before a password change the new salt", async () => {
    const user = await createUser({ salt: binary(salt) });
    const client = createClient(user);
    await users.updateOne(
      { _id: user._id },
      { $set: { salt: binary(newSalt), keyCheck: stored(4) } },
    );
    await expect(client.sync.getKeyCheck()).resolves.toEqual({
      salt: newSalt,
      keyCheck: checkOf(4),
    });
  });
});

describe("sync.addKeyCheck", () => {
  it("stores a check for the current salt, and changes nobody else's account", async () => {
    const [user, other] = [
      await createUser({ salt: binary(salt) }),
      await createUser({ salt: binary(salt) }),
    ];
    await expect(
      createClient(user).sync.addKeyCheck({ salt, keyCheck: checkOf(3) }),
    ).resolves.toEqual({ salt, keyCheck: checkOf(3) });
    expect(await find(user)).toEqual({
      ...user,
      keyCheck: stored(3),
      updatedAt: expect.any(Date),
    });
    expect(await find(other)).toEqual(other);
  });

  it("stores one in place of null", async () => {
    const user = await createUser({ salt: binary(salt), keyCheck: null });
    await createClient(user).sync.addKeyCheck({ salt, keyCheck: checkOf(3) });
    expect((await find(user)).keyCheck).toEqual(stored(3));
  });

  it("keeps the first of two that are sent at the same time, and returns it to both", async () => {
    for (let run = 0; run < 20; run++) {
      const user = await createUser({ salt: binary(salt) });
      const results = await Promise.all(
        [3, 4].map((fill) =>
          createClient(user).sync.addKeyCheck({
            salt,
            keyCheck: checkOf(fill),
          }),
        ),
      );
      const { keyCheck } = await find(user);
      const kept = {
        ciphertext: keyCheck!.ciphertext.toString("base64"),
        iv: keyCheck!.iv.toString("base64"),
      };
      expect(results).toEqual([
        { salt, keyCheck: kept },
        { salt, keyCheck: kept },
      ]);
    }
  });

  it("keeps the one that is there", async () => {
    const user = await createUser({
      salt: binary(salt),
      keyCheck: stored(3),
    });
    await expect(
      createClient(user).sync.addKeyCheck({ salt, keyCheck: checkOf(4) }),
    ).resolves.toEqual({ salt, keyCheck: checkOf(3) });
    expect(await find(user)).toEqual(user);
  });

  // This is also what a tab gets whose session is another account's by now.
  it("refuses a salt that isn't the user's as STALE_KEY", async () => {
    for (const fields of [
      { salt: binary(newSalt) },
      { salt: binary(newSalt), keyCheck: stored(4) },
      {},
    ]) {
      const user = await createUser(fields);
      await expect(
        createClient(user).sync.addKeyCheck({ salt, keyCheck: checkOf(3) }),
      ).rejects.toMatchObject(staleKey);
      expect(await find(user)).toEqual(user);
    }
  });

  it("stores none if the password changes after the call is authorized", async () => {
    const user = await createUser({ salt: binary(salt) });
    const client = createClient(user, () =>
      users.updateOne({ _id: user._id }, { $set: { salt: binary(newSalt) } }),
    );
    await expect(
      client.sync.addKeyCheck({ salt, keyCheck: checkOf(3) }),
    ).rejects.toMatchObject(staleKey);
    expect((await find(user)).keyCheck).toBeUndefined();
  });

  it.each([
    ["ciphertext", { ciphertext: base64(33, 3) }],
    ["ciphertext", { ciphertext: base64(31, 3) }],
    ["iv", { iv: base64(16, 3) }],
  ])("refuses a check with %s of another size", async (_, fields) => {
    const user = await createUser({ salt: binary(salt) });
    await expect(
      createClient(user).sync.addKeyCheck({
        salt,
        keyCheck: { ...checkOf(3), ...fields },
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await find(user)).toEqual(user);
  });
});
