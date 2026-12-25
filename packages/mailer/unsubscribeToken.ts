import { hkdfSync, randomUUID } from "crypto";
import { EncryptJWT, jwtDecrypt } from "jose";

// The token in unsubscribe links: the subscriber's email address, encrypted
// with EMAIL_SECRET. NextAuth made these before, so its format is kept,
// including the text its key is derived with. Links in emails sent earlier
// would stop working if any of it changed.
const KEY_INFO = "NextAuth.js Generated Encryption Key";
const MAX_AGE = "30d";

function getKey() {
  const secret = process.env.EMAIL_SECRET;
  if (!secret) throw new Error("EMAIL_SECRET env var not set");
  return new Uint8Array(hkdfSync("sha256", secret, "", KEY_INFO, 32));
}

export async function createUnsubscribeToken(email: string) {
  return new EncryptJWT({ email })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setIssuedAt()
    .setExpirationTime(MAX_AGE)
    .setJti(randomUUID())
    .encrypt(getKey());
}

/** Fails if the token is not valid or has expired. */
export async function readUnsubscribeToken(token: string) {
  const { payload } = await jwtDecrypt(token, getKey(), { clockTolerance: 15 });
  return payload;
}
