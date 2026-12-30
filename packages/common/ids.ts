const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * Makes an id for a new row, in the browser too: the time in seconds, and then
 * random bytes, as 24 lowercase hex characters. MongoDB's ids look the same, and
 * the rows from before the move to Postgres have those.
 */
export function createId(): string {
  const seconds = Math.floor(Date.now() / 1000);
  const random = crypto.getRandomValues(new Uint8Array(8));
  return seconds.toString(16).padStart(8, "0") + toHex(random);
}
