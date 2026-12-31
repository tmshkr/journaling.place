import type { User } from "common/prisma/generated/client";
import type { SessionUser } from "src/types";

/**
 * The user as the session has it: only the fields of SessionUser. Never the key
 * check, which is only read together with the salt that it belongs to
 * (`sync.getKeyCheck`), while a session can be older than a password change.
 */
export function toSessionUser(user: User): SessionUser {
  const { id, email, emailNotifications, salt } = user;
  return {
    id,
    email,
    emailNotifications,
    salt: salt && { type: "Buffer", data: Array.from(salt) },
  };
}
