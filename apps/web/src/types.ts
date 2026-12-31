import type { User } from "common/prisma/generated/client";

/**
 * The signed-in user, as /api/auth/get-session returns it. Add a field here and
 * in toSessionUser() when the browser needs it.
 */
export type SessionUser = Pick<User, "id" | "email" | "emailNotifications"> & {
  salt: { type: "Buffer"; data: number[] } | null;
};
