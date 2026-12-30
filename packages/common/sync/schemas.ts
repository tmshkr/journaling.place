// What the sync procedures send and take. The browser imports this too, so it
// imports nothing but zod and types.
import type { JournalStatus } from "../prisma/generated/client.ts";
import { z } from "zod";

// Lower case, as the database writes it, so that ids can be compared.
const objectId = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/)
  .toLowerCase();
const date = z.string().datetime();
/**
 * The most bytes, decoded from base64, that an entry's ciphertext can have.
 * Devices have the same limit built in, and a page of entries is sent as one
 * string, which Node limits, so it can't just be raised. It dates from when a
 * MongoDB document, with 16 KiB for the other fields, had to hold an entry.
 */
export const MAX_CIPHERTEXT_BYTES = 16 * 1024 * 1024 - 16 * 1024;
// Not zod's base64(), whose regex overflows the stack on a few million
// characters, which an entry with a pasted image has.
export const base64Schema = z
  .string()
  .refine(
    (text) => text.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(text),
    "Invalid base64",
  );
// Written out, because Prisma's enum would bring its client along.
const status = z.enum([
  "ACTIVE",
  "TRASHED",
  "DELETED",
] as const satisfies readonly JournalStatus[]);

export const syncEntrySchema = z.object({
  id: objectId,
  /** A new id for each version of the text. The server only compares it. */
  contentId: z.string().min(1).max(100),
  status,
  ciphertext: base64Schema.nullable(),
  iv: base64Schema.nullable(),
  /**
   * The salt of the key that the text is encrypted with. Empty on an entry
   * pulled for a user who has no salt, which push refuses as stale.
   */
  salt: z.union([base64Schema, z.literal("")]),
  prompt: z.object({ id: objectId, text: z.string() }).nullable(),
  version: z.number().int().nonnegative(),
  trashedAt: date.nullable(),
  createdAt: date,
  updatedAt: date,
});

export const pushRowSchema = z.object({
  // Old entries can be without text, or have an iv of another length, and a
  // device has to be able to trash them. What new text needs, push checks.
  entry: syncEntrySchema.refine(
    ({ status, ciphertext, iv }) =>
      (ciphertext === null) === (iv === null) &&
      (status !== "DELETED" || ciphertext === null),
    "ciphertext and iv go together, and a deleted entry has neither",
  ),
  /** The version that the device last knew the server had. */
  base: z
    .object({ contentId: syncEntrySchema.shape.contentId, status })
    .nullable(),
});

/**
 * Base64 of exactly `length` bytes. Zod runs this check even on text that
 * base64Schema has refused, so it must not scan the text: a regex such as
 * /=+$/ takes quadratic time on a long run of "=".
 */
function base64OfBytes(length: number) {
  const encodedLength = Math.ceil(length / 3) * 4;
  const padding = (3 - (length % 3)) % 3;
  return base64Schema.refine(
    (text) =>
      text.length === encodedLength &&
      (text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0) === padding,
    `Expected ${length} bytes`,
  );
}

/**
 * The text of every key check. It's the same for everyone, so it tells nothing
 * about the user or their entries.
 */
export const KEY_CHECK_TEXT = "journaling.place";
const AES_GCM_TAG_BYTES = 16;

/**
 * KEY_CHECK_TEXT, encrypted with the user's key. A password is right if its key
 * decrypts this.
 */
export const keyCheckSchema = z.object({
  ciphertext: base64OfBytes(KEY_CHECK_TEXT.length + AES_GCM_TAG_BYTES),
  iv: base64OfBytes(12),
});

/** A password change: every entry's text, encrypted with the new key. */
export const changePasswordSchema = z.object({
  /** The salt of the key that the entries were encrypted with until now. */
  salt: base64Schema,
  newSalt: base64OfBytes(16),
  /** Made with the new key. */
  keyCheck: keyCheckSchema,
  /** What the device has pulled up to. */
  checkpoint: z.number().int().nonnegative(),
  entries: z.array(
    z.object({
      id: objectId,
      ciphertext: base64Schema,
      iv: base64OfBytes(12),
    }),
  ),
});

export type KeyCheck = z.infer<typeof keyCheckSchema>;
export type SyncEntry = z.infer<typeof syncEntrySchema>;
export type PushRow = z.infer<typeof pushRowSchema>;
