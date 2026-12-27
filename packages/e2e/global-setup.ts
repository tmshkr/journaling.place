import { chromium, FullConfig } from "@playwright/test";
import { appEnv, env } from "@repo/env";
import { MongoClient } from "mongodb";
import { enterJournalPassword } from "./utils/enterJournalPassword";
import { signIn } from "./utils/signIn";

const { TEST_USER_EMAIL } = env;
const baseURL = new URL(env.BASE_URL || env.BETTER_AUTH_URL);

async function checkVersion(baseURL: URL) {
  const maxAttempts = 100;
  const url = new URL("/api/info", baseURL);
  let attempts = 0;
  while (true) {
    try {
      attempts++;
      const { version } = await fetch(url).then((res) => res.json());
      // Without VERSION_LABEL, test whatever version is deployed.
      if (!env.VERSION_LABEL) {
        console.log(`Testing deployed version ${version}`);
        return version;
      }
      if (version !== env.VERSION_LABEL) {
        throw new Error(
          `Version mismatch: ${version} (server) !== ${env.VERSION_LABEL} (client)`
        );
      }
      return version;
    } catch (err) {
      console.error(err.message);
      for (const key in err) {
        console.error(key, err[key]);
      }
      if (attempts >= maxAttempts) throw err;
      console.log(`Attempt ${attempts}: Retrying in 10 seconds...`);
      await new Promise((r) => setTimeout(r, 10000));
    }
  }
}

async function getMongoClient() {
  const mongoClient = new MongoClient(env.MONGO_URI);
  await mongoClient.connect().then(() => {
    console.log("Connected to MongoDB");
  });

  return mongoClient;
}

// Start every run from a clean slate: drop the test user's journals and
// salt so the tests create the journal password from scratch. Otherwise a
// salt or journal left by an earlier run (e.g. an interrupted password
// change) makes "testpassword" fail to decrypt, and setup hangs on the
// password modal.
async function resetTestUser(mongoClient: MongoClient) {
  const db = mongoClient.db();
  const user = await db
    .collection("User")
    .findOne({ email: TEST_USER_EMAIL });
  if (!user) return;
  const { deletedCount } = await db
    .collection("Journal")
    .deleteMany({ authorId: user._id });
  await db
    .collection("User")
    .updateOne({ _id: user._id }, { $unset: { salt: "" } });
  console.log(`Reset test user: removed salt and ${deletedCount} journals`);
}

async function globalSetup(config: FullConfig) {
  appEnv("e2e");
  await checkVersion(baseURL);
  const mongoClient = await getMongoClient();
  await resetTestUser(mongoClient);

  const browser = await chromium.launch({
    executablePath: env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  });
  const page = await browser.newPage({ baseURL: baseURL.toString() });
  await signIn(page, mongoClient);
  await enterJournalPassword(page);

  await browser.close();
}

export default globalSetup;
