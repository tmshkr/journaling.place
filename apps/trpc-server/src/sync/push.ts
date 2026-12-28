import { ORPCError } from "@orpc/server";
import { pushRowSchema, type PushRow } from "common/sync/schemas.ts";
import { Binary, type MongoClient, ObjectId } from "mongodb";
import { z } from "zod";
import { authorizedProcedure } from "../index.ts";
import { decidePush } from "./decidePush.ts";
import { stamped } from "./numbering.ts";
import { type PromptDocument, toSyncEntries } from "./toSyncEntries.ts";
import {
  type JournalDocument,
  userWrite,
  type UserTransaction,
} from "./userWrite.ts";

/**
 * Saves the entries that a device changed, in one transaction. A row that
 * conflicts with the server's version isn't saved, and that version is
 * returned.
 */
export const push = authorizedProcedure
  .input(
    z.object({
      salt: z.string().base64(),
      rows: z
        .array(pushRowSchema)
        .max(20)
        .refine(
          (rows) =>
            new Set(rows.map(({ entry }) => entry.id)).size === rows.length,
          "The same entry twice",
        ),
    }),
  )
  .handler(async ({ context, input }) => {
    const { user, mongoClient } = context;
    const { salt, rows } = input;

    const conflicts = await userWrite(
      mongoClient,
      user.id,
      { salt },
      async (tx) => {
        const conflicting: JournalDocument[] = [];
        for (const row of rows) {
          const current = await applyRow(mongoClient, tx, row);
          if (current) conflicting.push(current);
        }
        // `salt` is the user's current one, or userWrite would have refused.
        return toSyncEntries(mongoClient, tx.session, conflicting, salt);
      },
    );
    return { conflicts };
  });

/** Returns the server's version of the entry if the row conflicts with it. */
async function applyRow(
  mongoClient: MongoClient,
  tx: UserTransaction,
  row: PushRow,
) {
  const { session, journals, user, nextSeq } = tx;
  const _id = new ObjectId(row.entry.id);

  const current = await journals.findOne({ _id }, { session });
  if (current && !current.authorId.equals(user._id)) {
    throw new ORPCError("NOT_FOUND");
  }

  const decision = decidePush(
    current && { contentId: current.contentId!, status: current.status },
    row,
  );
  switch (decision) {
    case "conflict":
      return current;
    case "acknowledge":
      // A new number, so that the device pulls it and sees that it's saved.
      await journals.updateOne(
        { _id },
        { $set: { syncSeq: nextSeq() } },
        { session },
      );
      return;
    case "insert":
      return insertEntry(mongoClient, tx, row.entry);
    case "update":
      return updateEntry(tx, row.entry, current!, 1);
    case "trashThenDelete":
      // Trashing and deleting are two writes.
      return updateEntry(tx, row.entry, current!, 2);
  }
}

async function insertEntry(
  mongoClient: MongoClient,
  { session, journals, user, nextSeq }: UserTransaction,
  entry: PushRow["entry"],
) {
  const now = new Date();
  const updatedAt = notAfter(entry.updatedAt, now);
  const trashedAt = trashedAtOf(entry, now);
  // The prompt may be gone, which mustn't keep the entry from being saved.
  const prompt =
    entry.status !== "DELETED" && entry.prompt
      ? await mongoClient
          .db()
          .collection<PromptDocument>("Prompt")
          .findOne(
            { _id: new ObjectId(entry.prompt.id) },
            { session, projection: { _id: 1 } },
          )
      : null;

  await journals.insertOne(
    stamped({
      _id: new ObjectId(entry.id),
      authorId: user._id,
      ...(prompt && { promptId: prompt._id }),
      ...(entry.status !== "DELETED" && textOf(entry)),
      status: entry.status,
      ...(trashedAt && { trashedAt }),
      createdAt: notAfter(entry.createdAt, now),
      updatedAt,
      version: 1,
      syncSeq: nextSeq(),
      contentId: entry.contentId,
    }),
    { session },
  );
}

/** Leaves the creation date and, unless the entry is deleted, the prompt. */
async function updateEntry(
  { session, journals, nextSeq }: UserTransaction,
  entry: PushRow["entry"],
  current: JournalDocument,
  writes: number,
) {
  const now = new Date();
  const updatedAt = notAfter(entry.updatedAt, now);
  const trashedAt = trashedAtOf(entry, now) ?? current.trashedAt;
  const fields = {
    status: entry.status,
    contentId: entry.contentId,
    updatedAt,
    syncSeq: nextSeq(),
  };

  await journals.updateOne(
    { _id: current._id },
    {
      ...(entry.status === "DELETED"
        ? {
            $set: stamped({ ...fields, ...(trashedAt && { trashedAt }) }),
            $unset: { ciphertext: "", iv: "", stampedIv: "", promptId: "" },
          }
        : entry.status === "TRASHED"
          ? {
              $set: stamped({
                ...fields,
                ...textOf(entry),
                trashedAt: trashedAt ?? updatedAt,
              }),
            }
          : {
              $set: stamped({ ...fields, ...textOf(entry) }),
              $unset: { trashedAt: "" },
            }),
      $inc: { version: writes },
    },
    { session },
  );
}

/** For an entry that isn't deleted, which the schema gives both. */
const textOf = ({ ciphertext, iv }: PushRow["entry"]) => ({
  ciphertext: new Binary(Buffer.from(ciphertext!, "base64")),
  iv: new Binary(Buffer.from(iv!, "base64")),
});

const trashedAtOf = ({ status, trashedAt }: PushRow["entry"], now: Date) =>
  status !== "ACTIVE" && trashedAt ? notAfter(trashedAt, now) : undefined;

// A device's clock can be wrong, and an entry from the future would stay at
// the top of the list.
const notAfter = (date: string, now: Date) =>
  new Date(Math.min(Date.parse(date), now.getTime()));
