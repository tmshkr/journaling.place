import { KEY_CHECK_TEXT, keyCheckSchema } from "common/sync/schemas.ts";
import { expect, it } from "vitest";
import { decrypt, deriveKey } from "./cipher";
import { canDecrypt, createKeyCheck } from "./keyCheck";

const salt = crypto.getRandomValues(new Uint8Array(16));

it("makes a check that only the password's key decrypts, and the server takes", async () => {
  const key = await deriveKey("password", salt);
  const check = await createKeyCheck(key);
  expect(keyCheckSchema.safeParse(check).success).toBe(true);
  expect(await canDecrypt(key, check)).toBe(true);
  expect(await canDecrypt(await deriveKey("wrong", salt), check)).toBe(false);

  // Nothing about the user is in it.
  const bytes = (text: string) => new Uint8Array(Buffer.from(text, "base64"));
  expect(await decrypt(bytes(check.ciphertext), bytes(check.iv), key)).toBe(
    KEY_CHECK_TEXT,
  );
});
