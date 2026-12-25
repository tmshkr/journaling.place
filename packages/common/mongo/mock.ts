import { vi } from "vitest";
import { mockDeep } from "vitest-mock-extended";
import type { MongoClient } from "mongodb";

export const mongoMock = mockDeep<MongoClient>();

vi.mock("./client.ts", () => ({
  mongoClient: mongoMock,
}));
