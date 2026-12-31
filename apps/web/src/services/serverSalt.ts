import { getSessionUser } from "src/services/authClient";
import type { SessionUser } from "src/types";

/** A user's salt in base64, or null if they have none yet. */
export const saltText = ({ salt }: SessionUser) =>
  salt ? Buffer.from(salt.data).toString("base64") : null;

/** The salt that the signed-in user had when the session was last loaded. */
export function getServerSalt() {
  const user = getSessionUser();
  return user && saltText(user);
}
