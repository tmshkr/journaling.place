import type { SyncEntry } from "common/sync/schemas.ts";
import type { Binary, ClientSession, MongoClient, ObjectId } from "mongodb";
import type { JournalDocument } from "./userWrite.ts";

export interface PromptDocument {
  _id: ObjectId;
  text: string;
}

/**
 * Numbered entries as they are sent, each with the user's current salt and the
 * text of its prompt.
 */
export async function toSyncEntries(
  mongoClient: MongoClient,
  session: ClientSession,
  entries: JournalDocument[],
  salt: string | null,
): Promise<SyncEntry[]> {
  const promptIds = entries.flatMap(({ promptId }) => promptId ?? []);
  const prompts = await mongoClient
    .db()
    .collection<PromptDocument>("Prompt")
    .find({ _id: { $in: promptIds } }, { session, projection: { text: 1 } })
    .toArray();
  const texts = new Map(
    prompts.map(({ _id, text }) => [_id.toString(), text]),
  );

  return entries.map((entry) => {
    // Older code can leave the text or the prompt on a deleted entry.
    const deleted = entry.status === "DELETED";
    const promptId = deleted ? undefined : entry.promptId?.toString();
    const text = promptId && texts.get(promptId);
    return {
      id: entry._id.toString(),
      contentId: entry.contentId!,
      status: entry.status,
      ciphertext: deleted ? null : toBase64(entry.ciphertext),
      iv: deleted ? null : toBase64(entry.iv),
      // Old data: without a salt there is nothing to decrypt the entry with.
      salt: salt ?? "",
      prompt: text ? { id: promptId!, text } : null,
      version: entry.version!,
      trashedAt: entry.trashedAt?.toISOString() ?? null,
      createdAt: entry.createdAt.toISOString(),
      updatedAt: entry.updatedAt.toISOString(),
    };
  });
}

function toBase64(bytes?: Binary | null) {
  return bytes ? Buffer.from(bytes.buffer).toString("base64") : null;
}
