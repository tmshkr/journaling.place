// What the sync procedures send and take. The browser imports this too, so it
// imports nothing but zod and types.
import type { JournalStatus } from "@prisma/client";
import { z } from "zod";

// Lower case, as the database writes it, so that ids can be compared.
const objectId = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/)
  .toLowerCase();
const date = z.string().datetime();
const bytes = z.string().min(1).base64();
// Written out, because Prisma's enum would bring its client along.
const status = z.enum([
  "ACTIVE",
  "TRASHED",
  "DELETED",
] as const satisfies readonly JournalStatus[]);

export const syncEntrySchema = z.object({
  id: objectId,
  /** A random id for each version of the text. */
  contentId: z.string().min(1),
  status,
  ciphertext: bytes.nullable(),
  iv: bytes.nullable(),
  /** The salt of the key that the text is encrypted with. */
  salt: bytes,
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

export type SyncEntry = z.infer<typeof syncEntrySchema>;
export type PushRow = z.infer<typeof pushRowSchema>;
