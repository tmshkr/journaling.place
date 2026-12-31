import type { User } from "common/prisma/generated/client.ts";
import { betterAuth } from "better-auth";
import { sharedAuthOptions } from "common/auth/options.ts";
import { prisma } from "common/prisma/client.ts";

// Only reads sessions. The web app signs users in (apps/web/src/auth/auth.ts).
const options = sharedAuthOptions(prisma);
const auth = betterAuth({
  ...options,
  session: {
    ...options.session,
    // A refreshed session needs a new cookie, which couldn't be sent to the
    // browser from here.
    disableSessionRefresh: true,
  },
});

export interface Session {
  userId: string;
  /** The user's salt when the client connected. */
  salt: Uint8Array | null;
}

/** Whose session the cookie belongs to, or null if it isn't a valid one. */
export async function getSession(cookie?: string): Promise<Session | null> {
  if (!cookie) return null;

  const result = await auth.api.getSession({
    headers: new Headers({ cookie }),
  });
  if (!result) return null;

  const { userId } = result.session;
  const { salt } = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
  });
  return { userId, salt };
}

/**
 * Whether the user still has the salt they connected with. If they don't, the
 * password was changed since, and the client's key is out of date: an entry
 * it saves couldn't be decrypted with the new password.
 */
export function hasCurrentSalt(session: Session, user: User) {
  if (!user.salt) return true;
  return !!session.salt && Buffer.from(user.salt).equals(session.salt);
}
