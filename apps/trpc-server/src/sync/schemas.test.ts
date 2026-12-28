import { syncEntrySchema } from "common/sync/schemas.ts";
import { describe, expect, it } from "vitest";

const { ciphertext } = syncEntrySchema.shape;

describe("the bytes in a sync entry", () => {
  it.each(["AAAA", "AAA=", "AA==", "a+/9"])("accepts %s", (text) => {
    expect(ciphertext.safeParse(text).success).toBe(true);
  });

  it.each([
    "",
    "AAA",
    "A===",
    "====",
    "AA=A",
    "AA A",
    "AAA\n",
    "AA-_",
  ])("refuses %j", (text) => {
    expect(ciphertext.safeParse(text).success).toBe(false);
  });

  // An entry with a pasted image can be this big.
  it("checks 32 million characters", () => {
    const long = "A".repeat(32 * 1024 * 1024);

    expect(ciphertext.safeParse(long).success).toBe(true);
    expect(ciphertext.safeParse(`${long}!AAA`).success).toBe(false);
  });
});
