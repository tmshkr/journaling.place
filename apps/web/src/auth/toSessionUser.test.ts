import type { User } from "common/prisma/generated/client";
import { expect, it } from "vitest";
import { toSessionUser } from "./toSessionUser";

const salt = Buffer.alloc(16, 1);
const user = {
  id: "user",
  email: "user@example.com",
  emailNotifications: ["prompt_of_the_day"],
  salt,
  keyCheckCiphertext: new Uint8Array(32),
  keyCheckIv: new Uint8Array(12),
  name: "Name",
  syncSeq: 5,
  addedLater: "secret",
} as unknown as User;

// The session is cached, and read all over the app, so a field that is added to
// the user isn't in it by itself. Least of all the key check, which mustn't be
// used with a salt from another moment.
it("has only what the browser needs", () => {
  expect(toSessionUser(user)).toEqual({
    id: "user",
    email: "user@example.com",
    emailNotifications: ["prompt_of_the_day"],
    salt: { type: "Buffer", data: Array(16).fill(1) },
  });
  expect(toSessionUser({ ...user, salt: null }).salt).toBeNull();
});
