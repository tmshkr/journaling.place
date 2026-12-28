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

/** An entry with its bytes as they are sent. */
export function withBytesJson<
  Entry extends { ciphertext: Buffer | null; iv: Buffer | null }
>(entry: Entry) {
  return {
    ...entry,
    ciphertext: toBytesJson(entry.ciphertext),
    iv: toBytesJson(entry.iv),
  };
}

function toBytesJson(bytes: Buffer | null): BytesJson | null {
  return bytes && bytes.toJSON();
}
