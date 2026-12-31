// Every environment variable the repo uses. The rest of the code reads them
// from `env` below, never from process.env (.claude/rules/env.md).
//
// This is a single file on purpose: the tools that load it (Node, Next.js, ncc,
// ts-node and Playwright) disagree on how one TypeScript file may import another.
import { z } from "zod";

const text = () => z.string({ required_error: "is required" });

const matching = (pattern: RegExp, message: string) =>
  text().regex(pattern, message);

/** On when set to 1 or true, and off when unset, 0 or false. */
const flag = () =>
  z
    .string()
    .default("0")
    .refine(
      (value) => /^([01]|true|false)$/.test(value),
      "must be 1, true, 0 or false",
    )
    .transform((value) => value === "1" || value === "true");

// Write messages that don't repeat the value: it can be a secret, and they end
// up in logs. Zod's own messages for enums and literals do repeat it.
export const variables = {
  // The app
  DATABASE_URL: matching(
    /^postgres(ql)?:\/\//,
    "must start with postgresql:// or postgres://",
  ).describe(
    "Connection string of the Postgres database. It has to lead to Postgres itself, or to a pooler that keeps sessions, because the API server listens for notifications.",
  ),
  BETTER_AUTH_SECRET: text().describe(
    "Signs session cookies. The web app and the API server need the same one.",
  ),
  BETTER_AUTH_URL: text()
    .url("must be a URL, such as http://localhost:8080")
    .describe(
      "The site's address in the browser. Used in links and to name the session cookie, so the web app and the API server need the same one.",
    ),
  EMAIL_SECRET: text().describe(
    "Encrypts the email address in unsubscribe links. Changing it breaks the links in emails already sent.",
  ),
  EMAIL_SERVER: matching(
    /^smtps?:\/\//i,
    "must start with smtp:// or smtps://",
  ).describe("The SMTP server that sends email, with its login."),
  EMAIL_FROM: text().describe("The address sign-in emails are sent from."),
  TEST_USER_EMAIL: text()
    .email("must be an email address")
    .optional()
    .describe(
      "The user the e2e tests sign in as. Their sign-in links go to the `TestSignInLink` table instead of being emailed.",
    ),
  VERSION_LABEL: text()
    .optional()
    .describe(
      "The deployed version, which /api/info reports. The e2e tests wait until the app reports theirs, or test any version if it's unset.",
    ),
  USE_WEBLLM: flag().describe(
    "1 turns on what runs WebLLM in the browser: the follow-up question button in the editor, and, in development only, /dev/webllm, a page for measuring it.",
  ),
  CDN_PREFIX: text()
    .optional()
    .describe(
      "Where Next.js loads its assets from, if not from the site itself. Read when the web app is built.",
    ),

  // Read by libraries and tools
  NODE_ENV: matching(
    /^(development|production|test)$/,
    "must be development, production or test",
  )
    .optional()
    .describe("The mode Next.js, Better Auth and other libraries run in."),

  // The tests that need a real Postgres
  TEST_DATABASE_URL: matching(
    /^postgres(ql)?:\/\//,
    "must start with postgresql:// or postgres://",
  ).describe(
    "For tests only: the throwaway Postgres they create and drop databases in. `pnpm run test:postgres` starts one and sets it.",
  ),

  // The move to Postgres
  MONGO_URI: matching(
    /^mongodb(\+srv)?:\/\//,
    "must start with mongodb:// or mongodb+srv://",
  ).describe(
    "The MongoDB database that scripts/migrate-to-postgres copies from. Nothing else reads it.",
  ),
  TEST_MONGO_URI: matching(
    /^mongodb(\+srv)?:\/\//,
    "must start with mongodb:// or mongodb+srv://",
  ).describe(
    "For the tests of that script only: a throwaway MongoDB, which `pnpm run test:migration` starts.",
  ),

  // The e2e tests
  BASE_URL: text()
    .url("must be a URL")
    .optional()
    .describe(
      "The site the e2e tests run against. Defaults to BETTER_AUTH_URL.",
    ),
  NGROK_URL: text()
    .url("must be a URL")
    .optional()
    .describe(
      "An ngrok tunnel to run the e2e tests through, instead of BASE_URL.",
    ),
  MAILPIT_URL: text()
    .url("must be a URL, such as http://localhost:8025")
    .optional()
    .describe(
      "The Mailpit that gets all mail of the Docker test stack. The e2e tests read a second account's sign-in links from it, and skip the tests that need one if it's unset, as `staging` and `production` have none.",
    ),
  CF_SKIP_TOKEN: text()
    .optional()
    .describe(
      "Sent with the e2e tests' requests to skip Cloudflare's rate limit.",
    ),
  CI: text()
    .optional()
    .describe(
      "Set by GitHub Actions. Makes a leftover test.only fail the run.",
    ),
  PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: text()
    .optional()
    .describe("A Chromium to use instead of the one Playwright downloads."),
  PLAYWRIGHT_VIDEO: matching(/^(on|off)$/, "must be on or off")
    .default("on")
    .describe(
      "off stops Playwright from recording videos, which needs ffmpeg.",
    ),
};

type Variables = typeof variables;
export type VariableName = keyof Variables;
export type Env = {
  readonly [Name in VariableName]: z.output<Variables[Name]>;
};
type Source = Record<string, string | undefined>;

/**
 * The variables each app gets, including those that only its libraries read.
 * Under pm2 an app sees no others.
 */
export const apps = {
  web: [
    "DATABASE_URL",
    "BETTER_AUTH_SECRET",
    "BETTER_AUTH_URL",
    "EMAIL_SECRET",
    "EMAIL_SERVER",
    "EMAIL_FROM",
    "TEST_USER_EMAIL",
    "VERSION_LABEL",
    "USE_WEBLLM",
    "CDN_PREFIX",
    "NODE_ENV",
  ],
  "trpc-server": [
    "DATABASE_URL",
    "BETTER_AUTH_SECRET",
    "BETTER_AUTH_URL",
    "NODE_ENV",
  ],
  "prompt-of-the-day": [
    "DATABASE_URL",
    "BETTER_AUTH_URL",
    "EMAIL_SECRET",
    "EMAIL_SERVER",
    "NODE_ENV",
  ],
  "postgres-tests": ["TEST_DATABASE_URL"],
  "migrate-to-postgres": ["MONGO_URI", "DATABASE_URL"],
  "migration-tests": ["TEST_MONGO_URI", "TEST_DATABASE_URL"],
  e2e: [
    "BASE_URL",
    "NGROK_URL",
    "MAILPIT_URL",
    "DATABASE_URL",
    "TEST_USER_EMAIL",
    "VERSION_LABEL",
    "CF_SKIP_TOKEN",
    "CI",
    "PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH",
    "PLAYWRIGHT_VIDEO",
  ],
} satisfies Record<string, VariableName[]>;

export type AppName = keyof typeof apps;

function check(name: VariableName, source: Source) {
  // Docker Compose passes an optional variable that isn't set as "".
  const result = variables[name].safeParse(source[name] || undefined);
  if (result.success) return { value: result.data };

  const problems = result.error.issues.map((issue) => issue.message);
  return {
    problem: `${name} ${problems.join(", ")}. ${variables[name].description}`,
  };
}

/**
 * The environment variables, validated and typed. Each is checked when it's
 * read, not on import, because the images are built without secrets.
 */
export const env = new Proxy({} as Env, {
  get(_, name) {
    if (typeof name !== "string") return undefined;
    if (!Object.keys(variables).includes(name)) {
      throw new Error(`${name} isn't declared in packages/env`);
    }
    const { value, problem } = check(name as VariableName, process.env);
    if (problem) throw new Error(problem);
    return value;
  },
});

/**
 * Validates all of an app's variables and returns the ones that are set, as
 * the strings to start it with. Fails with a list of everything wrong.
 */
export function appEnv(
  app: AppName,
  source: Source = process.env,
): Record<string, string> {
  const problems: string[] = [];
  const result: Record<string, string> = {};
  for (const name of apps[app]) {
    const { problem } = check(name, source);
    const value = source[name];
    if (problem) problems.push(problem);
    else if (value) result[name] = value;
  }
  if (problems.length) {
    const list = problems.map((problem) => `\n  - ${problem}`).join("");
    throw new Error(`Invalid environment variables for ${app}:${list}`);
  }
  return result;
}
