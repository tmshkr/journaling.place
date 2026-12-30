// Not beside the page, because Next.js would build it as one.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createUnsubscribeToken } from "mailer/unsubscribeToken";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import handler from "src/pages/api/email/unsubscribe";

const { prisma, createUser } = await vi.hoisted(async () => {
  const { createPgliteTest } = await import("common/prisma/pgliteTest");
  return createPgliteTest();
});

vi.mock("src/lib/prisma", () => ({ prisma }));

const EMAIL = "test@journaling.place";
const TOPIC = "prompt_of_the_day";

let server: Server;

beforeAll(async () => {
  vi.stubEnv("EMAIL_SECRET", "unit-test-secret-0123456789-0123456789");
  // The templates are found from the app's folder.
  const app = fileURLToPath(new URL("../..", import.meta.url));
  vi.spyOn(process, "cwd").mockReturnValue(app);

  // Adds what Next.js does to a request and its response.
  server = createServer((req: any, res: any) => {
    const url = new URL(req.url, "http://localhost");
    req.query = Object.fromEntries(url.searchParams);
    req.body = { resubscribe: url.searchParams.get("resubscribe") };
    res.send = (body: string) => res.end(body);
    res.status = (code: number) => {
      res.statusCode = code;
      return res;
    };
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
});
afterAll(() => {
  server.close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function visit({
  method,
  email = EMAIL,
  resubscribe,
}: {
  method: "GET" | "POST";
  email?: string;
  resubscribe?: boolean;
}) {
  const { port } = server.address() as AddressInfo;
  const query = new URLSearchParams({
    topic: TOPIC,
    token: await createUnsubscribeToken(email),
    ...(resubscribe && { resubscribe: "true" }),
  });
  const response = await fetch(`http://localhost:${port}/?${query}`, {
    method,
  });
  return { status: response.status, text: await response.text() };
}

const topicsOf = async (email: string) =>
  (await prisma.user.findUniqueOrThrow({ where: { email } }))
    .emailNotifications;

it("unsubscribes, and says so if they already were", async () => {
  await createUser({ email: EMAIL, emailNotifications: [TOPIC] });
  await createUser({ email: "other@example.com", emailNotifications: [TOPIC] });

  const before = await visit({ method: "GET" });
  await expect(visit({ method: "POST" })).resolves.toMatchObject({
    status: 200,
  });
  const after = await visit({ method: "GET" });

  expect(await topicsOf(EMAIL)).toEqual([]);
  expect(await topicsOf("other@example.com")).toEqual([TOPIC]);
  expect(before.status).toBe(200);
  expect(before.text).not.toMatch(/already/i);
  expect(after.status).toBe(200);
  expect(after.text).toMatch(/already/i);
});

it("resubscribes twice without a second topic", async () => {
  await createUser({ email: EMAIL });

  for (let i = 0; i < 2; i++) {
    const { status } = await visit({ method: "POST", resubscribe: true });
    expect(status).toBe(200);
  }

  expect(await topicsOf(EMAIL)).toEqual([TOPIC]);
});

it("says that there's no such user", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const visitor of [
    { method: "GET" },
    { method: "POST" },
    { method: "POST", resubscribe: true },
  ] as const) {
    await expect(visit(visitor)).resolves.toEqual({
      status: 404,
      text: "User not found",
    });
  }
});
