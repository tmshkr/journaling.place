import { type MongoClient, ObjectId } from "mongodb";
import { numberEntries, unnumbered } from "./numbering.ts";
import type { JournalDocument } from "./documents.ts";
import { inUserSequence } from "./userWrite.ts";

/**
 * Numbers the user's entries that older code wrote, for a reader. Writers don't
 * need it, because userWrite does the same.
 */
export async function stampJournals(mongoClient: MongoClient, userId: string) {
  // Usually there is nothing to number, and then the user isn't written to.
  const found = await mongoClient
    .db()
    .collection<JournalDocument>("Journal")
    .findOne(unnumbered(new ObjectId(userId)), { projection: { _id: 1 } });
  if (!found) return;

  await inUserSequence(mongoClient, userId, numberEntries);
}
