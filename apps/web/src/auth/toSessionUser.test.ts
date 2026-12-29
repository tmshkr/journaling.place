import type { User } from "@prisma/client";
import { expect, it } from "vitest";
import { toSessionUser } from "./toSessionUser";

const salt = Buffer.alloc(16, 1);
const user = {
  id: "user",
  email: "user@example.com",
  salt,
  keyCheck: { salt, ciphertext: Buffer.alloc(32), iv: Buffer.alloc(12) },
} as unknown as User;

// The session is cached, and read all over the app. The check mustn't be used
// with a salt from another moment.
it("has the salt, but not the key check", () => {
  expect(toSessionUser(user)).toEqual({
    id: "user",
    email: "user@example.com",
    salt: { type: "Buffer", data: Array(16).fill(1) },
  });
  expect(
    toSessionUser({ ...user, salt: null, keyCheck: null }).salt,
  ).toBeNull();
});
