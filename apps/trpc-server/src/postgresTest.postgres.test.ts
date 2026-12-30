import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { createPostgresTest } from "./postgresTest.ts";

const one = createPostgresTest();
const other = createPostgresTest();

describe("createPostgresTest", () => {
  it("gives each a database of its own", async () => {
    await one.createUser();
    await expect(one.prisma.user.count()).resolves.toBe(1);
    await expect(other.prisma.user.count()).resolves.toBe(0);
  });
});

// The tests' server is in Tokyo's time zone.
describe("a client from createPrismaClient", () => {
  it("reads and writes the same moment, whatever the server's time zone", async () => {
    const createdAt = new Date("2026-01-02T03:04:05.678Z");
    const { id } = await one.createUser({ createdAt });
    const client = new Client({ connectionString: one.url });
    await client.connect();
    const { rows } = await client.query(
      `SELECT "createdAt", current_setting('TimeZone') AS zone
       FROM "User" WHERE id = $1`,
      [id],
    );
    await client.end();

    expect(rows).toEqual([{ createdAt, zone: "Asia/Tokyo" }]);
    await expect(
      one.prisma.user.findUniqueOrThrow({ where: { id } }),
    ).resolves.toMatchObject({ createdAt });
  });

  it("dates a row that the database gives its time", async () => {
    const started = Date.now();
    const { createdAt } = await one.createUser();
    expect(Math.abs(createdAt.getTime() - started)).toBeLessThan(60_000);
  });
});
