import type { User } from "@prisma/client";
import type { SessionUser } from "src/types";

/**
 * The user as the session has it. Without the key check, which is only read
 * together with the salt that it belongs to (`sync.getKeyCheck`), while a
 * session can be older than a password change.
 */
export function toSessionUser({ salt, keyCheck, ...user }: User): SessionUser {
  return { ...user, salt: salt && { type: "Buffer", data: Array.from(salt) } };
}
