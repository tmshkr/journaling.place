import { ORPCError } from "@orpc/server";
import { Binary, type ObjectId } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { createMongoTest } from "../mongoTest.ts";

const {
  mongoClient,
  users,
  journals,
  createUser,
  insertNumberedJournal,
  createClient,
} = createMongoTest();

const oldSalt = new Binary(Buffer.from([9]));
const newSalt = Buffer.from([1, 2, 3]);

/** A user with an entry of each status, the deleted one already empty. */
async function account() {
  const user = await createUser({ salt: oldSalt });
  const active = await insertNumberedJournal(user._id, {
    version: 3,
    contentId: "active",
    updatedAt: new Date(2026, 0, 1),
  });
  const trashed = await insertNumberedJournal(user._id, { status: "TRASHED" });
  const deleted = await insertNumberedJournal(user._id, {
    status: "DELETED",
    ciphertext: null,
    iv: null,
  });
  return { user, active, trashed, deleted };
}

const reencrypted = (id: ObjectId) => ({
  id: id.toString(),
  ciphertext: Buffer.from("text").toJSON(),
  iv: Buffer.from("iv").toJSON(),
});

const find = async (id: ObjectId) => (await journals.findOne({ _id: id }))!;
const findUser = async (id: ObjectId) => (await users.findOne({ _id: id }))!;

const change = (
  user: Awaited<ReturnType<typeof createUser>>,
  ids: ObjectId[],
) =>
  createClient(user).user.updatePassword({
    salt: newSalt.toJSON(),
    journals: ids.map(reencrypted),
  });

describe("updatePassword", () => {
  it("saves the salt and the journals, numbering each", async () => {
    const { user, active, trashed } = await account();

    await expect(change(user, [active._id, trashed._id])).resolves.toBe("OK");

    expect(await findUser(user._id)).toMatchObject({
      salt: new Binary(newSalt),
      syncSeq: 2,
    });
    const saved = await find(active._id);
    expect(saved).toMatchObject({
      ciphertext: new Binary(Buffer.from("text")),
      iv: new Binary(Buffer.from("iv")),
      stampedIv: new Binary(Buffer.from("iv")),
      stampedStatus: "ACTIVE",
      version: 4,
      syncSeq: 1,
      contentId: "active",
      updatedAt: active.updatedAt,
    });
    expect(await find(trashed._id)).toMatchObject({
      stampedStatus: "TRASHED",
      version: 1,
      syncSeq: 2,
      contentId: expect.any(String),
    });
  });

  it("doesn't put text back into a deleted entry", async () => {
    const { user, active, trashed, deleted } = await account();

    await change(user, [active._id, trashed._id, deleted._id]);

    expect(await find(deleted._id)).toEqual(deleted);
  });

  it("changes nothing if another password change got in after authorization", async () => {
    const { user, active, trashed } = await account();
    const otherSalt = new Binary(Buffer.from([7]));
    const client = createClient(user, () =>
      users.updateOne({ _id: user._id }, { $set: { salt: otherSalt } }),
    );

    await expect(
      client.user.updatePassword({
        salt: newSalt.toJSON(),
        journals: [active._id, trashed._id].map(reencrypted),
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });

    expect((await findUser(user._id)).salt).toEqual(otherSalt);
    expect(await find(active._id)).toEqual(active);
  });

  it("re-encrypts an entry whose id is sent in upper case", async () => {
    const { user, active, trashed } = await account();

    await createClient(user).user.updatePassword({
      salt: newSalt.toJSON(),
      journals: [active._id, trashed._id].map((id) => ({
        ...reencrypted(id),
        id: id.toString().toUpperCase(),
      })),
    });

    expect((await find(active._id)).iv).toEqual(new Binary(Buffer.from("iv")));
  });

  // This client doesn't know about the check, so it can't send a new one.
  it("removes the check of the old password", async () => {
    const { user, active, trashed } = await account();
    const keyCheck = {
      salt: oldSalt,
      ciphertext: new Binary(Buffer.alloc(32, 3)),
      iv: new Binary(Buffer.alloc(12, 3)),
    };
    await users.updateOne({ _id: user._id }, { $set: { keyCheck } });
    vi.spyOn(console, "error").mockImplementation(() => {});

    // Not if the change fails.
    await expect(change(user, [active._id])).rejects.toThrow();
    expect((await findUser(user._id)).keyCheck).toEqual(keyCheck);

    await change(user, [active._id, trashed._id]);
    expect(await findUser(user._id)).not.toHaveProperty("keyCheck");
  });

  it("changes the salt of a user with no entries", async () => {
    const user = await createUser({ salt: oldSalt });

    await expect(change(user, [])).resolves.toBe("OK");

    expect((await findUser(user._id)).salt).toEqual(new Binary(newSalt));
  });

  it("saves nothing when an entry was not re-encrypted", async () => {
    const { user, active } = await account();
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(change(user, [active._id])).rejects.toBeInstanceOf(ORPCError);

    expect(await findUser(user._id)).toEqual(user);
    expect(await find(active._id)).toEqual(active);
  });

  it("fails, rather than reporting success, when a write fails", async () => {
    const { user, active, trashed } = await account();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const setValidator = (validator: object) =>
      mongoClient.db().command({ collMod: "Journal", validator });
    // Refuses the trashed entry, which is written after the active one.
    await setValidator({
      $or: [{ status: { $ne: "TRASHED" } }, { version: { $exists: false } }],
    });

    try {
      await expect(
        change(user, [active._id, trashed._id]),
      ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    } finally {
      await setValidator({});
    }

    expect(await findUser(user._id)).toEqual(user);
    expect(await find(active._id)).toEqual(active);
  });

  it("is refused as unauthorized once legacy writes are blocked", async () => {
    const { user, active, trashed } = await account();
    await users.updateOne(
      { _id: user._id },
      { $set: { legacyWritesBlocked: true } },
    );

    await expect(change(user, [active._id, trashed._id])).rejects.toMatchObject(
      { code: "UNAUTHORIZED" },
    );
    expect(await find(active._id)).toEqual(active);
  });
});
