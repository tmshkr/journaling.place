// How the Prisma CLI finds the schema, the migrations and the database.
import { defineConfig } from "prisma/config";
import { env } from "./packages/env/index.ts";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: databaseUrl() },
});

// `prisma generate` needs no database, and runs where there is none, such as in
// the image build. The other commands then say that the address is missing.
function databaseUrl() {
  try {
    return env.DATABASE_URL;
  } catch {
    return undefined;
  }
}
