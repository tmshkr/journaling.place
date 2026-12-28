import { Binary } from "mongodb";
import { describe, expect, it } from "vitest";
import { createMongoTest } from "../mongoTest.ts";

const { users, createUser, createClient } = createMongoTest();

const setSalt = (user: Awaited<ReturnType<typeof createUser>>, byte: number) =>
  createClient(user).user.setSalt({ salt: Buffer.from([byte]).toJSON() });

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
});
