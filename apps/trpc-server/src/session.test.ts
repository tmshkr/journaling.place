import type { User } from "common/prisma/generated/client.ts";
import { makeSignature } from "better-auth/crypto";
import { prismaMock } from "common/prisma/mock.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SECRET = "test-only-better-auth-secret-0123456789";
const TOKEN = "session-token";
const DAY = 24 * 60 * 60 * 1000;

vi.stubEnv("BETTER_AUTH_SECRET", SECRET);
vi.stubEnv("BETTER_AUTH_URL", "http://localhost:8080");
// Imported here because it reads the variables above.
const { getSession, hasCurrentSalt } = await import("./session.ts");

let user: User;

it("uses the mocked clients", async () => {
  await import("common/mongo/mock.ts");
  const { prisma } = await import("common/prisma/client.ts");
  const { mongoClient } = await import("common/mongo/client.ts");
  expect(vi.isMockFunction(prisma.user.create)).toBe(true);
  expect(vi.isMockFunction(mongoClient.db)).toBe(true);
});

async function sessionCookie(secret: string) {
  const signature = await makeSignature(TOKEN, secret);
  const value = encodeURIComponent(`${TOKEN}.${signature}`);
  return `other=1; better-auth.session_token=${value}`;
}

function saveSession(expiresAt: Date) {
  const session = {
    id: "6b2dd50f7d00f6255c72b9b1",
    token: TOKEN,
    userId: user.id,
    expiresAt,
    ipAddress: null,
    userAgent: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const find: any = async ({ where }) =>
    where.token.equals === TOKEN ? session : null;
  prismaMock.session.findFirst.mockImplementation(find);
  // Better Auth deletes a session that has expired.
  prismaMock.session.findMany.mockResolvedValue([]);
}

beforeEach(async () => {
  user = await prismaMock.user.create({
    data: { email: "test@journaling.place" },
  });
  user.salt = Buffer.from([1, 2, 3]);
  prismaMock.user.findFirst.mockResolvedValue(user);
  saveSession(new Date(Date.now() + DAY));
});

describe("getSession", () => {
  it("returns the user's id and salt", async () => {
    await expect(getSession(await sessionCookie(SECRET))).resolves.toEqual({
      userId: user.id,
      salt: user.salt,
    });
  });

  it("rejects a cookie signed with another secret", async () => {
    const cookie = await sessionCookie("another-secret");
    await expect(getSession(cookie)).resolves.toBeNull();
  });

  it("rejects an expired session", async () => {
    saveSession(new Date(Date.now() - DAY));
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
