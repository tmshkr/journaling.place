import { z } from "zod";

/**
 * Bytes as they are sent in both directions: a Buffer turned into JSON.
 * JSON.stringify does the same to a Buffer, but without its type showing it.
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
    ciphertext: Buffer | null;
    iv: Buffer | null;
    stampedIv?: Buffer | null;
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

function toBytesJson(bytes: Buffer | null): BytesJson | null {
  return bytes && bytes.toJSON();
}
