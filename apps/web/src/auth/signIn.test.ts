// Better Auth with its real settings and a real database, so an upgrade of
// either that they don't agree on fails here.
import { makeSignature } from "better-auth/crypto";
import { createId } from "common/ids";
import { sendWelcomeEmail } from "mailer";
import { beforeEach, expect, it, vi } from "vitest";

const { prisma, createUser } = await vi.hoisted(async () => {
  const { createPgliteTest } = await import("common/prisma/pgliteTest");
  return createPgliteTest();
});

vi.mock("src/lib/prisma", () => ({ prisma }));
vi.mock("mailer", () => ({ sendWelcomeEmail: vi.fn() }));

const BASE_URL = "http://localhost:3000";
const SECRET = "unit-test-secret-0123456789-0123456789";
const DAY = 24 * 60 * 60 * 1000;
const EMAIL = "test@journaling.place";
const ID = /^[0-9a-f]{24}$/;

vi.stubEnv("BETTER_AUTH_URL", BASE_URL);
vi.stubEnv("BETTER_AUTH_SECRET", SECRET);
// Its links go to the database instead of an email.
vi.stubEnv("TEST_USER_EMAIL", EMAIL);
// Imported here because it reads the variables above.
const { auth } = await import("./auth");

beforeEach(() => vi.mocked(sendWelcomeEmail).mockClear());

async function requestLink() {
  await auth.api.signInMagicLink({
    body: { email: EMAIL, callbackURL: "/journal" },
    headers: new Headers(),
  });
  const { url } = await prisma.testSignInLink.findUniqueOrThrow({
    where: { email: EMAIL },
  });
  return url;
}

/** Signs in with a link, and returns the browser's cookies. */
async function signIn() {
  const response = await auth.handler(new Request(await requestLink()));
  expect(response.headers.get("location")).toBe(`${BASE_URL}/journal`);
  return response.headers
    .getSetCookie()
    .map((text) => text.split(";")[0])
    .join("; ");
}

const getSession = (cookie: string) =>
  auth.api.getSession({ headers: new Headers({ cookie }) });

it("signs a new user in with a link, with ids in our format", async () => {
  const cookie = await signIn();

  const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } });
  expect(user).toMatchObject({
    id: expect.stringMatching(ID),
    emailVerified: true,
    emailNotifications: ["prompt_of_the_day"],
    salt: null,
  });
  await expect(prisma.session.findMany()).resolves.toMatchObject([
    { id: expect.stringMatching(ID), userId: user.id },
  ]);
  expect(sendWelcomeEmail).toHaveBeenCalledExactlyOnceWith(EMAIL);
  await expect(getSession(cookie)).resolves.toMatchObject({
    user: { id: user.id, email: EMAIL, salt: null },
  });
});

it("replaces a link that wasn't used", async () => {
  const first = await requestLink();
  expect(await requestLink()).not.toBe(first);
});

it("signs in a user from before, whose emailVerified is false", async () => {
  const salt = new Uint8Array(16).fill(1);
  const { id } = await createUser({ email: EMAIL, salt, emailVerified: false });

  const session = await getSession(await signIn());

  expect(session?.user).toMatchObject({
    id,
    salt: { type: "Buffer", data: Array.from(salt) },
  });
  await expect(prisma.user.findMany()).resolves.toMatchObject([
    { id, salt, emailVerified: true },
  ]);
  expect(sendWelcomeEmail).not.toHaveBeenCalled();
});

it("accepts a session that was created before the move", async () => {
  const { id } = await createUser({ email: EMAIL });
  const token = "a-token-from-before";
  await prisma.session.create({
    data: {
      id: createId(),
      userId: id,
      token,
      expiresAt: new Date(Date.now() + 10 * DAY),
      createdAt: new Date(Date.now() - 20 * DAY),
      updatedAt: new Date(Date.now() - 20 * DAY),
    },
  });
  const signature = await makeSignature(token, SECRET);
  const value = encodeURIComponent(`${token}.${signature}`);

  const session = await getSession(`better-auth.session_token=${value}`);

  expect(session?.user.id).toBe(id);
});
