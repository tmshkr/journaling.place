import type { User } from "common/prisma/generated/client.ts";
import { describe, expect, it } from "vitest";
import { createPostgresTest } from "../postgresTest.ts";

const { prisma, createUser, createClient } = createPostgresTest();

const base64 = (length: number, fill: number) =>
  Buffer.alloc(length, fill).toString("base64");
const bytes = (text: string) => new Uint8Array(Buffer.from(text, "base64"));

const salt = base64(16, 1);
const newSalt = base64(16, 2);
const checkOf = (fill: number) => ({
  ciphertext: base64(32, fill),
  iv: base64(12, fill),
});
/** A check as the database has it. */
const stored = (fill: number) => ({
  keyCheckCiphertext: bytes(checkOf(fill).ciphertext),
  keyCheckIv: bytes(checkOf(fill).iv),
});

const find = ({ id }: User) => prisma.user.findUniqueOrThrow({ where: { id } });
const staleKey = { code: "CONFLICT", data: { reason: "STALE_KEY" } };

describe("sync.getKeyCheck", () => {
  it("returns the check with the user's salt", async () => {
    const user = await createUser({
      salt: bytes(salt),
      ...stored(3),
    });
    await expect(createClient(user).sync.getKeyCheck()).resolves.toEqual({
      salt,
      keyCheck: checkOf(3),
    });
  });

  it("returns only the salt if there is no check", async () => {
    const user = await createUser({ salt: bytes(salt) });
    await expect(createClient(user).sync.getKeyCheck()).resolves.toEqual({
      salt,
      keyCheck: null,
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
    const user = await createUser({ salt: bytes(salt) });
    const client = createClient(user);
    await prisma.user.update({
      where: { id: user.id },
      data: { salt: bytes(newSalt), ...stored(4) },
    });
    await expect(client.sync.getKeyCheck()).resolves.toEqual({
      salt: newSalt,
      keyCheck: checkOf(4),
    });
  });
});

describe("sync.addKeyCheck", () => {
  it("stores a check for the current salt, and changes nobody else's account", async () => {
    const [user, other] = [
      await createUser({ salt: bytes(salt) }),
      await createUser({ salt: bytes(salt) }),
    ];
    await expect(
      createClient(user).sync.addKeyCheck({ salt, keyCheck: checkOf(3) }),
    ).resolves.toEqual({ salt, keyCheck: checkOf(3) });
    expect(await find(user)).toEqual({
      ...user,
      ...stored(3),
      updatedAt: expect.any(Date),
    });
    expect(await find(other)).toEqual(other);
  });

  it("keeps the first of two that are sent at the same time, and returns it to both", async () => {
    for (let run = 0; run < 20; run++) {
      const user = await createUser({ salt: bytes(salt) });
      const results = await Promise.all(
        [3, 4].map((fill) =>
          createClient(user).sync.addKeyCheck({
            salt,
            keyCheck: checkOf(fill),
          }),
        ),
      );
      const { keyCheckCiphertext, keyCheckIv } = await find(user);
      const kept = {
        ciphertext: Buffer.from(keyCheckCiphertext!).toString("base64"),
        iv: Buffer.from(keyCheckIv!).toString("base64"),
      };
      expect(results).toEqual([
        { salt, keyCheck: kept },
        { salt, keyCheck: kept },
      ]);
    }
  });

  it("keeps the one that is there", async () => {
    const user = await createUser({
      salt: bytes(salt),
      ...stored(3),
    });
    await expect(
      createClient(user).sync.addKeyCheck({ salt, keyCheck: checkOf(4) }),
    ).resolves.toEqual({ salt, keyCheck: checkOf(3) });
    expect(await find(user)).toEqual(user);
  });

  // This is also what a tab gets whose session is another account's by now.
  it("refuses a salt that isn't the user's as STALE_KEY", async () => {
    for (const fields of [
      { salt: bytes(newSalt) },
      { salt: bytes(newSalt), ...stored(4) },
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
    const user = await createUser({ salt: bytes(salt) });
    const client = createClient(user, () =>
      prisma.user.update({
        where: { id: user.id },
        data: { salt: bytes(newSalt) },
      }),
    );
    await expect(
      client.sync.addKeyCheck({ salt, keyCheck: checkOf(3) }),
    ).rejects.toMatchObject(staleKey);
    expect((await find(user)).keyCheckCiphertext).toBeNull();
  });

  it.each([
    ["ciphertext", { ciphertext: base64(33, 3) }],
    ["ciphertext", { ciphertext: base64(31, 3) }],
    ["iv", { iv: base64(16, 3) }],
  ])("refuses a check with %s of another size", async (_, fields) => {
    const user = await createUser({ salt: bytes(salt) });
    await expect(
      createClient(user).sync.addKeyCheck({
        salt,
        keyCheck: { ...checkOf(3), ...fields },
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await find(user)).toEqual(user);
  });
});
