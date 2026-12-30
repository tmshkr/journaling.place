// Moves everything from MONGO_URI to DATABASE_URL. The app must not run
// meanwhile. See "Moving to Postgres" in pulumi/README.md.
import { appEnv, env } from "@repo/env";
import { prisma } from "common/prisma/client.ts";
import { MongoClient } from "mongodb";
import { migrate } from "./migrate.ts";

appEnv("migrate-to-postgres");

const mongoClient = new MongoClient(env.MONGO_URI);
try {
  const ok = await migrate({
    mongo: mongoClient.db(),
    prisma,
    log: (line) => console.log(line),
  });
  console.log(ok ? "✅ Everything is in Postgres" : "❌ Don't switch");
  process.exitCode = ok ? 0 : 1;
} finally {
  await mongoClient.close();
  await prisma.$disconnect();
}
