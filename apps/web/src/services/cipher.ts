// The key derivation and encryption behind crypto.ts and keyring.ts. It holds
// no key and imports nothing.

/** Derives the AES-GCM key for a password and salt, with PBKDF2. */
export async function deriveKey(password: string, salt: Uint8Array) {
  if (!password) throw new Error("No password provided");
  if (!salt) throw new Error("No salt provided");
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    { name: "PBKDF2" },
    false,
    ["deriveBits", "deriveKey"]
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: salt as BufferSource,
      iterations: 100000,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

/** Encrypts text under a new random IV. */
export async function encrypt(plaintext: string, key: CryptoKey) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plaintext)
  );
  return { ciphertext, iv };
}

/** Decrypts text, rejecting if the key or IV isn't the one it was made with. */
export async function decrypt(
  ciphertext: BufferSource,
  iv: Uint8Array,
  key: CryptoKey
) {
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    ciphertext
  );
  return new TextDecoder().decode(decrypted);
}
