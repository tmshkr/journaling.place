import { getSessionUser } from "src/services/authClient";

/** The salt in the session, in base64, or null if the user has none yet. */
export function getServerSalt() {
  const salt = getSessionUser()?.salt;
  return salt ? Buffer.from(salt.data).toString("base64") : null;
}
