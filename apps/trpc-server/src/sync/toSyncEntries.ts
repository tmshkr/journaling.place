import type { Journal, Prisma } from "common/prisma/generated/client.ts";
import type { SyncEntry } from "common/sync/schemas.ts";

/**
 * Entries as they are sent, each with the user's current salt and the text of
 * its prompt.
 */
export async function toSyncEntries(
  tx: Prisma.TransactionClient,
  entries: Journal[],
  salt: string | null,
): Promise<SyncEntry[]> {
  const promptIds = entries.flatMap(({ promptId }) => promptId ?? []);
  const prompts = await tx.prompt.findMany({
    where: { id: { in: promptIds } },
    select: { id: true, text: true },
  });
  const promptsById = new Map(prompts.map((prompt) => [prompt.id, prompt]));

  return entries.map((entry) => {
    // Older code can have left the text or the prompt on a deleted entry.
    const deleted = entry.status === "DELETED";
    return {
      id: entry.id,
      contentId: entry.contentId,
      status: entry.status,
      ciphertext: deleted ? null : toBase64(entry.ciphertext),
      iv: deleted ? null : toBase64(entry.iv),
      // Old data: without a salt there is nothing to decrypt the entry with.
      salt: salt ?? "",
      prompt: (!deleted && promptsById.get(entry.promptId ?? "")) || null,
      version: entry.version,
      trashedAt: entry.trashedAt?.toISOString() ?? null,
      createdAt: entry.createdAt.toISOString(),
      updatedAt: entry.updatedAt.toISOString(),
    };
  });
}

/** Bytes from the database as the sync procedures send them. */
export function toBase64(bytes: Uint8Array): string;
export function toBase64(bytes: Uint8Array | null): string | null;
export function toBase64(bytes: Uint8Array | null) {
  return bytes && Buffer.from(bytes).toString("base64");
}
