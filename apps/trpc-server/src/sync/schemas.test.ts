import { performance } from "node:perf_hooks";
import { changePasswordSchema, syncEntrySchema } from "common/sync/schemas.ts";
import { describe, expect, it } from "vitest";

const { ciphertext } = syncEntrySchema.shape;

describe("the bytes in a sync entry", () => {
  it.each(["AAAA", "AAA=", "AA==", "a+/9"])("accepts %s", (text) => {
    expect(ciphertext.safeParse(text).success).toBe(true);
  });

  it.each(["", "AAA", "A===", "====", "AA=A", "AA A", "AAA\n", "AA-_"])(
    "refuses %j",
    (text) => {
      expect(ciphertext.safeParse(text).success).toBe(false);
    },
  );

  // An entry with a pasted image can be this big.
  it("checks 32 million characters", () => {
    const long = "A".repeat(32 * 1024 * 1024);

    expect(ciphertext.safeParse(long).success).toBe(true);
    expect(ciphertext.safeParse(`${long}!AAA`).success).toBe(false);
  });
});

it("takes a contentId of up to 100 characters", () => {
  const { contentId } = syncEntrySchema.shape;

  // As the web app makes them.
  const id = `${Date.now()}-${crypto.randomUUID()}`;
  expect(contentId.safeParse(id).success).toBe(true);
  expect(contentId.safeParse("a".repeat(100)).success).toBe(true);
  expect(contentId.safeParse("a".repeat(101)).success).toBe(false);
});

describe("the bytes of a password change", () => {
  const { newSalt, entries } = changePasswordSchema.shape;
  const { iv } = entries.element.shape;
  const base64 = (length: number) => Buffer.alloc(length).toString("base64");

  it.each([
    ["newSalt", newSalt, 16],
    ["iv", iv, 12],
  ])("takes exactly the bytes of %s", (_, schema, length) => {
    expect(schema.safeParse(base64(length)).success).toBe(true);
    for (const wrong of [length - 1, length + 1]) {
      expect(schema.safeParse(base64(wrong)).success).toBe(false);
    }
  });

  // Zod runs the check of the length even on text that isn't base64, and one
  // that takes quadratic time would stop the server for everyone.
  it.each([
    ["newSalt", newSalt],
    ["iv", iv],
  ])("refuses a long run of = as %s quickly", (_, schema) => {
    const long = `${"=".repeat(1024 * 1024)}x`;
    const started = performance.now();

    expect(schema.safeParse(long).success).toBe(false);

    expect(performance.now() - started).toBeLessThan(500);
  });
});
