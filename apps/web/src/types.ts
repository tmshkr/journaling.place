import { User } from "@prisma/client";

/** The signed-in user, as /api/auth/get-session returns it. */
export type SessionUser = Omit<User, "salt" | "keyCheck"> & {
  salt: { type: "Buffer"; data: number[] } | null;
};
