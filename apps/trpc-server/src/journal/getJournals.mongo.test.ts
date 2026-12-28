import { Binary, ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { createMongoTest } from "../mongoTest.ts";

const { journals, createUser, insertJournal, createClient } = createMongoTest();

const salt = Buffer.from([1, 2, 3]);
const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60 * 1000);

async function account() {
  const user = await createUser({ salt: new Binary(salt) });
  return { user, client: createClient(user) };
}

const ids = (entries: { id: string }[]) => entries.map(({ id }) => id);

describe("getJournals", () => {
  // The device's updatedAt can be from before an old tab's last sync.
  it("returns an entry pushed since ts, though its updatedAt is older", async () => {
    const { client } = await account();
    const id = new ObjectId().toHexString();
    const anHourAgo = minutesAgo(60).toISOString();
    await client.sync.push({
      salt: salt.toString("base64"),
      rows: [
        {
          entry: {
            id,
            contentId: "first",
            status: "ACTIVE",
            ciphertext: Buffer.from("text").toString("base64"),
            iv: Buffer.alloc(12).toString("base64"),
            salt: salt.toString("base64"),
            prompt: null,
            version: 0,
            trashedAt: null,
            createdAt: anHourAgo,
            updatedAt: anHourAgo,
          },
          base: null,
        },
      ],
    });

    const page = await client.journal.getJournals({
      ts: minutesAgo(1).getTime(),
    });

    expect(ids(page.journals)).toEqual([id]);
    for (const field of ["writtenAt", "stampedIv", "stampedStatus"]) {
      expect(page.journals[0]).not.toHaveProperty(field);
    }
  });

  // Entries from before writtenAt, or written by older code.
  it("finds an entry without writtenAt by its updatedAt", async () => {
    const { user, client } = await account();
    const recent = await insertJournal(user._id);
    await insertJournal(user._id, { updatedAt: minutesAgo(60) });

    const page = await client.journal.getJournals({
      ts: minutesAgo(1).getTime(),
    });

    expect(ids(page.journals)).toEqual([recent._id.toString()]);
  });

  // Numbering changes nothing that an old tab shows, so it mustn't download the
  // whole journal again after the deploy.
  it("doesn't return an old entry again once it has its first number", async () => {
    const { user, client } = await account();
    await insertJournal(user._id, { updatedAt: minutesAgo(60) });
    await client.sync.pull({ after: 0, limit: 100 });

    const page = await client.journal.getJournals({
      ts: minutesAgo(1).getTime(),
    });

    expect(page.journals).toEqual([]);
  });

  // Older code doesn't set writtenAt, and may leave updatedAt as it was.
  it("returns a numbered entry that older code has changed since", async () => {
    const { user, client } = await account();
    const { _id } = await insertJournal(user._id, {
      updatedAt: minutesAgo(60),
    });
    const { checkpoint } = await client.sync.pull({ after: 0, limit: 100 });
    await journals.updateOne({ _id }, { $set: { status: "TRASHED" } });
    await client.sync.pull({ after: checkpoint, limit: 100 });

    const page = await client.journal.getJournals({
      ts: minutesAgo(1).getTime(),
    });

    expect(ids(page.journals)).toEqual([_id.toString()]);
  });

  it("returns every entry without a ts", async () => {
    const { user, client } = await account();
    await insertJournal(user._id);
    await insertJournal(user._id, { updatedAt: minutesAgo(60) });

    expect((await client.journal.getJournals({})).journals).toHaveLength(2);
  });

  it("pages through both kinds, newest updatedAt first", async () => {
    const { user, client } = await account();
    // Alternately found by writtenAt and by updatedAt.
    const entries = Array.from({ length: 150 }, (_, i) => ({
      _id: new ObjectId(),
      authorId: user._id,
      status: "ACTIVE" as const,
      createdAt: minutesAgo(60),
      updatedAt: new Date(Date.now() - i - (i % 2 ? 0 : 60 * 60 * 1000)),
      ...(i % 2 === 0 && { writtenAt: new Date() }),
    }));
    await journals.insertMany(entries);
    const ts = minutesAgo(1).getTime();

    const first = await client.journal.getJournals({ ts });
    const second = await client.journal.getJournals({
      ts,
      cursor: first.nextCursor,
    });

    expect(second.nextCursor).toBeUndefined();
    expect(ids([...first.journals, ...second.journals])).toEqual(
      [...entries]
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
        .map(({ _id }) => _id.toString()),
    );
  });
});
