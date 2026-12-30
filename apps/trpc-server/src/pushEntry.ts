import { randomUUID } from "node:crypto";
import { createId } from "common/ids.ts";
import type { createTestClient } from "./testClient.ts";

/** Saves a new entry with `sync.push`, and returns its id. For tests only. */
export async function pushEntry(
  client: ReturnType<typeof createTestClient>,
  saltBytes: Uint8Array,
) {
  const salt = Buffer.from(saltBytes).toString("base64");
  const id = createId();
  const now = new Date().toISOString();
  await client.sync.push({
    salt,
    rows: [
      {
        entry: {
          id,
          contentId: randomUUID(),
          status: "ACTIVE",
          ciphertext: Buffer.from("text").toString("base64"),
          iv: Buffer.alloc(12).toString("base64"),
          salt,
          prompt: null,
          version: 0,
          trashedAt: null,
          createdAt: now,
          updatedAt: now,
        },
        base: null,
      },
    ],
  });
  return id;
}
