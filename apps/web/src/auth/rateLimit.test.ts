import { betterAuth } from "better-auth";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { rateLimit } from "./rateLimit";

const BASE_URL = "http://localhost:3000";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});

// Reads the session `count` times, `interval` ms apart, and returns the
// statuses of the replies. Each test uses its own address, because Better Auth
// counts requests in memory that every instance shares.
async function readSessions(ip: string, count: number, interval: number) {
  const auth = betterAuth({
    baseURL: BASE_URL,
    secret: "unit-test-secret-0123456789-0123456789",
    // Off by default outside of production.
    rateLimit: { ...rateLimit, enabled: true },
  });
  const statuses: number[] = [];
  for (let i = 0; i < count; i++) {
    const response = await auth.handler(
      new Request(`${BASE_URL}/api/auth/get-session`, {
        headers: { "x-forwarded-for": ip },
      }),
    );
    statuses.push(response.status);
    vi.setSystemTime(Date.now() + interval);
  }
  return statuses;
}

test("steady session reads are never refused", async () => {
  const statuses = await readSessions("203.0.113.1", 300, 1500);
  expect(statuses.filter((status) => status !== 200)).toEqual([]);
});

test("a flood of session reads is refused", async () => {
  const statuses = await readSessions("203.0.113.2", 150, 1);
  expect(statuses).toContain(429);
});
