import { vi } from "vitest";
import { mockDeep } from "vitest-mock-extended";
import type { MongoClient } from "mongodb";

/**
 * Stands in for the MongoDB client, so that unit tests never connect to a
 * database. It has no implementations on purpose: a fake would only repeat our
 * assumptions about transactions, write conflicts and Change Streams. Test code
 * that queries MongoDB against a real one, in a `*.mongo.test.ts` file
 * (`pnpm run test:mongo`). If a unit test needs just one result or error, stub
 * that call in the test itself.
 */
export const mongoMock = mockDeep<MongoClient>();

vi.mock("./client.ts", () => ({
  mongoClient: mongoMock,
}));
