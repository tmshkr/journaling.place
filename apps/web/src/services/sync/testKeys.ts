// What tests that don't sync anything share with those that do. A test file
// that uses it has to mock `localForage` with `./memoryStorage`.
import { deriveKey } from "../cipher";
import * as keyring from "../keyring";

export const base64 = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes as Uint8Array).toString("base64");

export async function newKey(password: string) {
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(password, saltBytes);
  return { key, saltBytes, salt: base64(saltBytes) };
}
export type Key = Awaited<ReturnType<typeof newKey>>;
export const makeCurrent = ({ key, saltBytes }: Key) =>
  keyring.saveKey(key, saltBytes);

/** A promise to wait at, and the function that lets everyone through. */
export function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  let reach = () => {};
  const reached = new Promise<void>((resolve) => (reach = resolve));
  return {
    open,
    reached,
    wait() {
      reach();
      return opened;
    },
  };
}
