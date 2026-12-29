// The real plugin with a database in memory, so an upgrade that changes how it
// stores links or sessions fails here.
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { magicLink } from "better-auth/plugins";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  findLinkEmail,
  magicLinkStorage,
  OTHER_ACCOUNT_PAGE,
  refuseOtherAccount,
} from "./otherAccount";

const BASE_URL = "http://localhost:3000";
const DAY = 24 * 60 * 60;

type Row = Record<string, any>;
let db: Record<"user" | "session" | "account" | "verification", Row[]>;
let auth: ReturnType<typeof createAuth>;
/** The link that was sent last. */
let sent: string;
/** The browser's cookies. */
let cookie: string;

function createAuth() {
  return betterAuth({
    baseURL: BASE_URL,
    secret: "unit-test-secret-0123456789-0123456789",
    database: memoryAdapter(db),
    rateLimit: { enabled: false },
    logger: { disabled: true },
    hooks: { before: refuseOtherAccount },
    plugins: [
      magicLink({
        ...magicLinkStorage,
        expiresIn: DAY,
        sendMagicLink: ({ url }) => void (sent = url),
      }),
    ],
  });
}

async function requestLink(email: string) {
  await auth.api.signInMagicLink({
    body: { email, callbackURL: "/journal", errorCallbackURL: "/signin" },
    headers: new Headers(),
  });
  return sent;
}

/** Opens a link in the browser, and returns where that leads. */
async function open(link: string) {
  const response = await auth.handler(
    new Request(link, { headers: { cookie } })
  );
  const setCookies = response.headers.getSetCookie();
  if (setCookies.length) {
    cookie = setCookies.map((text) => text.split(";")[0]).join("; ");
  }
  const location = response.headers.get("location");
  const url = location ? new URL(location) : null;
  return { status: response.status, url, setCookies };
}

const tokenOf = (link: string) => new URL(link).searchParams.get("token")!;
const emailOf = async (token: string) =>
  findLinkEmail({
    token,
    internalAdapter: (await auth.$context).internalAdapter,
  });

beforeEach(() => {
  db = { user: [], session: [], account: [], verification: [] };
  auth = createAuth();
  cookie = "";
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const signIn = async (email: string) => open(await requestLink(email));

it("refuses another account's link while someone is signed in", async () => {
  await signIn("a@example.com");
  const cookieOfA = cookie;
  const link = await requestLink("b@example.com");

  const { url, setCookies } = await open(link);
  expect(url?.origin).toBe(BASE_URL);
  expect(url?.pathname).toBe(OTHER_ACCOUNT_PAGE);
  expect(url?.searchParams.get("token")).toBe(tokenOf(link));
  expect(url?.href).not.toMatch(/example\.com|%40|@/);
  expect(setCookies).toEqual([]);
  expect(cookie).toBe(cookieOfA);
  expect(db.session).toHaveLength(1);
  expect(db.user.map(({ email }) => email)).toEqual(["a@example.com"]);
});

it("doesn't use the link up, so it works after logging out", async () => {
  await signIn("a@example.com");
  const link = await requestLink("b@example.com");
  await open(link);
  await open(link);
  cookie = "";
  expect((await open(link)).url?.pathname).toBe("/journal");
  expect(db.user).toHaveLength(2);
});

it("also refuses one of an account that exists", async () => {
  await signIn("b@example.com");
  cookie = "";
  await signIn("a@example.com");
  expect((await signIn("b@example.com")).url?.pathname).toBe(
    OTHER_ACCOUNT_PAGE
  );
});

it.each(["a@example.com", "A@Example.com"])(
  "accepts a link of the same account, for %s",
  async (email) => {
    await signIn("a@example.com");
    expect((await signIn(email)).url?.pathname).toBe("/journal");
    expect(db.user).toHaveLength(1);
    expect(db.session).toHaveLength(2);
  }
);

it.each([
  ["has expired", () => void (db.session[0].expiresAt = new Date(0))],
  ["was revoked", () => void db.session.splice(0)],
  ["isn't signed by the server", () => void (cookie = cookie.slice(0, -9))],
])("accepts any link if the session %s", async (_, happen) => {
  await signIn("a@example.com");
  const link = await requestLink("b@example.com");
  happen();
  expect((await open(link)).url?.pathname).toBe("/journal");
  expect(db.user).toHaveLength(2);
});

it("leaves the error about an invalid or expired link to the plugin", async () => {
  await signIn("a@example.com");
  const link = await requestLink("b@example.com");
  const expectInvalid = async (link: string) => {
    const { url } = await open(link);
    expect(url?.pathname).toBe("/signin");
    expect(url?.searchParams.get("error")).toBe("INVALID_TOKEN");
  };
  await expectInvalid(link.replace(tokenOf(link), "unknown"));
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + (DAY + 1) * 1000 });
  db.session[0].expiresAt = new Date(Date.now() + DAY * 1000);
  await expectInvalid(link);
});

it.each(["findSession", "findVerificationValue", "findUserByEmail"] as const)(
  "accepts no link if %s fails",
  async (name) => {
    await signIn("a@example.com");
    const link = await requestLink("b@example.com");
    const { internalAdapter } = await auth.$context;
    vi.spyOn(internalAdapter, name).mockRejectedValueOnce(
      new Error("no database")
    );
    const { status, url, setCookies } = await open(link);
    expect(status).toBe(500);
    expect(url).toBeNull();
    expect(setCookies).toEqual([]);
    expect(db.session).toHaveLength(1);
    expect(db.verification).toHaveLength(1);
  }
);

it("tells a link's address to whoever has it, until it's used or expires", async () => {
  const link = await requestLink("b@example.com");
  const token = tokenOf(link);
  expect(await emailOf(token)).toBe("b@example.com");
  expect(await emailOf(token)).toBe("b@example.com");
  expect(await emailOf(token.toLowerCase())).toBeNull();
  expect(await emailOf("")).toBeNull();
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + (DAY + 1) * 1000 });
  expect(await emailOf(token)).toBeNull();
  vi.useRealTimers();

  const used = await requestLink("b@example.com");
  await open(used);
  expect(await emailOf(tokenOf(used))).toBeNull();
});
