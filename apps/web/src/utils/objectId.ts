const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * Makes an id for a new entry, in the format of MongoDB's ObjectId: the time in
 * seconds, and then random bytes. The entry keeps it when it's synced.
 */
export function createObjectId() {
  const seconds = Math.floor(Date.now() / 1000);
  const random = crypto.getRandomValues(new Uint8Array(8));
  return seconds.toString(16).padStart(8, "0") + toHex(random);
}
