// Tells whether a key is the right one: it decrypts the account's key check, a
// fixed text that was encrypted with it. The bytes are base64 here.
import { KEY_CHECK_TEXT, type KeyCheck } from "common/sync/schemas.ts";
import { decrypt, encrypt } from "./cipher";

const toBase64 = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes as Uint8Array).toString("base64");
const fromBase64 = (text: string) =>
  new Uint8Array(Buffer.from(text, "base64"));

/** Makes the check that only this key passes. */
export async function createKeyCheck(key: CryptoKey): Promise<KeyCheck> {
  const { ciphertext, iv } = await encrypt(KEY_CHECK_TEXT, key);
  return { ciphertext: toBase64(ciphertext), iv: toBase64(iv) };
}

/** Whether a key decrypts a text, such as a key check or an entry's. */
export function canDecrypt(
  key: CryptoKey,
  { ciphertext, iv }: { ciphertext: string; iv: string },
) {
  return decrypt(fromBase64(ciphertext), fromBase64(iv), key).then(
    () => true,
    () => false,
  );
}
