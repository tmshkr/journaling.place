/**
 * The most characters of entries that a password change may send. All of them
 * go in one message, and the API server closes the connection when one is over
 * 104,857,600 bytes: the default `maxPayload` of `ws`, which createServer.ts
 * doesn't change. The rest leaves room for what else the message has.
 */
export const MAX_MESSAGE_LENGTH = 100_000_000;
/** An entry's id and iv, and the JSON around them, with some to spare. */
const LENGTH_PER_ENTRY = 100;

interface SentEntry {
  /** In base64, which has one byte for each character. */
  ciphertext: { length: number };
}

/** Whether the entries are more than one message can carry. */
export function isTooLarge(entries: readonly SentEntry[]) {
  const length = entries.reduce(
    (sum, { ciphertext }) => sum + ciphertext.length + LENGTH_PER_ENTRY,
    0
  );
  return length > MAX_MESSAGE_LENGTH;
}
