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

/** An entry with its bytes as they are sent. */
export function withBytesJson<
  Entry extends {
    ciphertext: Uint8Array | null;
    iv: Uint8Array | null;
  }
>(entry: Entry) {
  return {
    ...entry,
    ciphertext: toBytesJson(entry.ciphertext),
    iv: toBytesJson(entry.iv),
  };
}

function toBytesJson(bytes: Uint8Array | null): BytesJson | null {
  return bytes && Buffer.from(bytes).toJSON();
}

/** Base64 as the bytes that Prisma takes. */
export const fromBase64 = (text: string) =>
  new Uint8Array(Buffer.from(text, "base64"));
