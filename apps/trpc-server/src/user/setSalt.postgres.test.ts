import type { User } from "common/prisma/generated/client.ts";
import { describe, expect, it } from "vitest";
import { createPostgresTest } from "../postgresTest.ts";

const { prisma, createUser, createClient } = createPostgresTest();

const base64 = (length: number, fill: number) =>
  Buffer.alloc(length, fill).toString("base64");
const checkOf = (fill: number) => ({
  ciphertext: base64(32, fill),
  iv: base64(12, fill),
});

const setSalt = (user: User, byte: number) =>
  createClient(user).user.setSalt({
    salt: Buffer.from([byte]).toJSON(),
    keyCheck: checkOf(byte),
  });

const find = ({ id }: User) => prisma.user.findUniqueOrThrow({ where: { id } });
const saltOf = async (user: User) => (await find(user)).salt;

describe("setSalt", () => {
  it("sets the salt of a user who has none", async () => {
    const user = await createUser();

    await expect(setSalt(user, 1)).resolves.toBe("OK");

    expect(await saltOf(user)).toEqual(new Uint8Array([1]));
  });

  it("sets only one of two salts sent at the same time", async () => {
    const user = await createUser();

    const results = await Promise.allSettled([
      setSalt(user, 1),
      setSalt(user, 2),
    ]);

    expect(results.map((result) => result.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const winner = results[0].status === "fulfilled" ? 1 : 2;
    expect(await saltOf(user)).toEqual(new Uint8Array([winner]));
  });

  it("saves the check with the salt", async () => {
    const user = await createUser();

    await createClient(user).user.setSalt({
      salt: Buffer.alloc(16, 1).toJSON(),
      keyCheck: checkOf(3),
    });

    await expect(find(user)).resolves.toMatchObject({
      salt: new Uint8Array(16).fill(1),
      keyCheckCiphertext: new Uint8Array(32).fill(3),
      keyCheckIv: new Uint8Array(12).fill(3),
    });
  });

  // Nothing could tell whether a password is right.
  it("refuses a salt without a check", async () => {
    const user = await createUser();
    await expect(
      createClient(user).user.setSalt({
        salt: Buffer.alloc(16, 1).toJSON(),
      } as any),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await find(user)).toEqual(user);
  });

  // Of two devices that create a password at once.
  it("keeps the check of the salt that was first", async () => {
    for (let run = 0; run < 20; run++) {
      const user = await createUser();

      const results = await Promise.allSettled(
        [1, 2].map((fill) =>
          createClient(user).user.setSalt({
            salt: Buffer.alloc(16, fill).toJSON(),
            keyCheck: checkOf(fill),
          }),
        ),
      );

      const winner = results[0].status === "fulfilled" ? 1 : 2;
      await expect(createClient(user).sync.getKeyCheck()).resolves.toEqual({
        salt: base64(16, winner),
        keyCheck: checkOf(winner),
      });
    }
  });

  it("refuses a check of another size, and then saves no salt either", async () => {
    const user = await createUser();
    await expect(
      createClient(user).user.setSalt({
        salt: Buffer.alloc(16, 1).toJSON(),
        keyCheck: { ...checkOf(3), ciphertext: base64(100, 3) },
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await find(user)).toEqual(user);
  });
});
