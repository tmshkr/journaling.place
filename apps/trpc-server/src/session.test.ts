import type { User } from "common/prisma/generated/client.ts";
import { makeSignature } from "better-auth/crypto";
import { createId } from "common/ids.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SECRET = "test-only-better-auth-secret-0123456789";
const TOKEN = "session-token";
const DAY = 24 * 60 * 60 * 1000;

const { prisma, createUser } = await vi.hoisted(async () => {
  const { createPgliteTest } = await import("common/prisma/pgliteTest.ts");
  return createPgliteTest();
});

vi.mock("common/prisma/client.ts", () => ({ prisma }));

vi.stubEnv("BETTER_AUTH_SECRET", SECRET);
vi.stubEnv("BETTER_AUTH_URL", "http://localhost:8080");
// Imported here because it reads the variables above.
const { getSession, hasCurrentSalt } = await import("./session.ts");

let user: User;

async function sessionCookie(secret: string) {
  const signature = await makeSignature(TOKEN, secret);
  const value = encodeURIComponent(`${TOKEN}.${signature}`);
  return `other=1; better-auth.session_token=${value}`;
}

const saveSession = (expiresAt: Date) =>
  prisma.session.create({
    data: { id: createId(), token: TOKEN, userId: user.id, expiresAt },
  });

beforeEach(async () => {
  user = await createUser({ salt: new Uint8Array([1, 2, 3]) });
});

describe("getSession", () => {
  it("returns the user's id and salt", async () => {
    await saveSession(new Date(Date.now() + DAY));
    await expect(getSession(await sessionCookie(SECRET))).resolves.toEqual({
      userId: user.id,
      salt: user.salt,
    });
  });

  it("rejects a cookie signed with another secret", async () => {
    await saveSession(new Date(Date.now() + DAY));
    const cookie = await sessionCookie("another-secret");
    await expect(getSession(cookie)).resolves.toBeNull();
  });

  it("rejects an expired session", async () => {
    await saveSession(new Date(Date.now() - DAY));
    const cookie = await sessionCookie(SECRET);
    await expect(getSession(cookie)).resolves.toBeNull();
  });

  it("returns null without a session cookie", async () => {
    await expect(getSession()).resolves.toBeNull();
    await expect(getSession("other=1")).resolves.toBeNull();
  });
});

describe("hasCurrentSalt", () => {
  it("compares salts by their bytes, not by their type", () => {
    user.salt = new Uint8Array([1, 2]);
    const isCurrent = (salt: Uint8Array | null) =>
      hasCurrentSalt({ userId: user.id, salt }, user);
    expect(isCurrent(Buffer.from([1, 2]))).toBe(true);
    expect(isCurrent(Buffer.from([1, 3]))).toBe(false);
    expect(isCurrent(null)).toBe(false);
  });
});
