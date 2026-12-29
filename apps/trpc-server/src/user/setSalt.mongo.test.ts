import { Binary } from "mongodb";
import { describe, expect, it } from "vitest";
import { createMongoTest } from "../mongoTest.ts";

const { users, createUser, createClient } = createMongoTest();

const setSalt = (user: Awaited<ReturnType<typeof createUser>>, byte: number) =>
  createClient(user).user.setSalt({ salt: Buffer.from([byte]).toJSON() });

const base64 = (length: number, fill: number) =>
  Buffer.alloc(length, fill).toString("base64");
const checkOf = (fill: number) => ({
  ciphertext: base64(32, fill),
  iv: base64(12, fill),
});

const saltOf = async (user: Awaited<ReturnType<typeof createUser>>) =>
  (await users.findOne({ _id: user._id }))!.salt;

describe("setSalt", () => {
  it("sets the salt of a user who has none", async () => {
    const user = await createUser();

    await expect(setSalt(user, 1)).resolves.toBe("OK");

    expect(await saltOf(user)).toEqual(new Binary(Buffer.from([1])));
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
    expect(await saltOf(user)).toEqual(new Binary(Buffer.from([winner])));
  });

  it("saves the check with the salt", async () => {
    const user = await createUser();

    await createClient(user).user.setSalt({
      salt: Buffer.alloc(16, 1).toJSON(),
      keyCheck: checkOf(3),
    });

    const salt = new Binary(Buffer.alloc(16, 1));
    const saved = (await users.findOne({ _id: user._id }))!;
    expect(saved.salt).toEqual(salt);
    expect(saved.keyCheck).toEqual({
      ciphertext: new Binary(Buffer.alloc(32, 3)),
      iv: new Binary(Buffer.alloc(12, 3)),
    });
  });

  it("leaves no check that isn't for the salt, if an older tab sends none", async () => {
    const user = await createUser({
      salt: null,
      keyCheck: {
        ciphertext: new Binary(Buffer.alloc(32, 3)),
        iv: new Binary(Buffer.alloc(12, 3)),
      },
    });
    await createClient(user).user.setSalt({
      salt: Buffer.alloc(16, 1).toJSON(),
    });
    expect(await users.findOne({ _id: user._id })).not.toHaveProperty(
      "keyCheck",
    );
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
    expect(await users.findOne({ _id: user._id })).toEqual(user);
  });
});
