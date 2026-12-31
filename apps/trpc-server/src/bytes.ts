import { z } from "zod";

/**
 * Bytes as they are sent in both directions: a Buffer turned into JSON.
 * JSON.stringify does the same to a Buffer, but not to the Uint8Array that
 * Prisma returns.
 */
export const bytesSchema = z.object({
  type: z.literal("Buffer"),
  data: z.array(z.number()),
});

export type BytesJson = z.infer<typeof bytesSchema>;

/**
 * An entry with its bytes as they are sent, and without `stampedIv`,
 * `stampedStatus` and `writtenAt`, which only the server uses.
 */
export function withBytesJson<
  Entry extends {
    ciphertext: Uint8Array | null;
    iv: Uint8Array | null;
    stampedIv?: Uint8Array | null;
    stampedStatus?: string | null;
    writtenAt?: Date | null;
  }
>(entry: Entry) {
  const { stampedIv, stampedStatus, writtenAt, ...sent } = entry;
  return {
    ...sent,
    ciphertext: toBytesJson(entry.ciphertext),
    iv: toBytesJson(entry.iv),
  };
}

function toBytesJson(bytes: Uint8Array | null): BytesJson | null {
  return bytes && Buffer.from(bytes).toJSON();
}
