import { Binary } from "mongodb";
import { expect, it } from "vitest";
import { mockDeep } from "vitest-mock-extended";
import { legacyRouter } from "../legacyTrpc.ts";
import { createMongoTest } from "../mongoTest.ts";
import type { Signals } from "../sync/signals.ts";

const {
  mongoClient,
  prisma,
  users,
  journals,
  createUser,
  insertJournal,
  createClient,
} = createMongoTest();

const salt = Buffer.from([9]);

/** A user with an entry, and the change that an older tab asks for. */
async function account() {
  const user = await createUser({
    salt: new Binary(salt),
    keyCheck: {
      ciphertext: new Binary(Buffer.alloc(32, 3)),
      iv: new Binary(Buffer.alloc(12, 3)),
    },
  });
  // It has no number yet, and doesn't get one here.
  const { _id } = await insertJournal(user._id);
  const change = {
    salt: Buffer.from([1, 2, 3]).toJSON(),
    journals: [
      {
        id: _id.toString(),
        ciphertext: Buffer.from("text").toJSON(),
        iv: Buffer.from("iv").toJSON(),
      },
    ],
  };
  const stored = async () => ({
    user: await users.findOne({ _id: user._id }),
    journals: await journals.find({ authorId: user._id }).toArray(),
  });
  return { user, change, stored };
}

const refusal = {
  code: "FORBIDDEN",
  message: expect.stringContaining("Your password wasn't changed. Reload"),
};

it("refuses an older tab over /orpc, and changes nothing", async () => {
  const { user, change, stored } = await account();
  const before = await stored();
  await expect(
    createClient(user).user.updatePassword(change),
  ).rejects.toMatchObject(refusal);
  expect(await stored()).toEqual(before);
});

it("refuses an older tab over /trpc, and changes nothing", async () => {
  const { user, change, stored } = await account();
  const before = await stored();
  const caller = legacyRouter.createCaller({
    session: Promise.resolve({ userId: user._id.toString(), salt }),
    prisma,
    mongoClient,
    signals: mockDeep<Signals>(),
  });
  await expect(caller.user.updatePassword(change)).rejects.toMatchObject(
    refusal,
  );
  expect(await stored()).toEqual(before);
});
