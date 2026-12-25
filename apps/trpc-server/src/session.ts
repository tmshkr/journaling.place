import { User } from "@prisma/client";

// The web app, which runs Better Auth, is in the same container.
const WEB_URL = "http://localhost:3000";

export interface Session {
  userId: string;
  /** The user's salt when the client connected. */
  salt: Buffer | null;
}

/**
 * Asks the web app whose session the cookie belongs to. Better Auth can't be
 * imported here, because it's only published as ES modules.
 */
export async function getSession(cookie?: string): Promise<Session | null> {
  if (!cookie) return null;

  // A refreshed session needs a new cookie, which couldn't be sent to the
  // browser from here.
  const res = await fetch(
    `${WEB_URL}/api/auth/get-session?disableRefresh=true`,
    { headers: { cookie } }
  );
  if (!res.ok) {
    throw new Error(`Unable to get the session: ${res.status}`);
  }

  const body = await res.json();
  if (!body?.user) return null;
  const { id, salt } = body.user;
  return { userId: id, salt: salt && Buffer.from(salt.data) };
}

/**
 * Whether the user still has the salt they connected with. If they don't, the
 * password was changed since, and the client's key is out of date: an entry
 * it saves couldn't be decrypted with the new password.
 */
export function hasCurrentSalt(session: Session, user: User) {
  if (!user.salt) return true;
  return !!session.salt && user.salt.equals(session.salt);
}
