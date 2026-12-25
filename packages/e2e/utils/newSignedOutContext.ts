import { env } from "@repo/env";
import { test, Browser } from "@playwright/test";
const { CF_SKIP_TOKEN } = env;

// A new browser context without the session saved in storageState.json. Its
// requests carry the token that skips Cloudflare's rate limit, which would
// otherwise answer some of them with a 429 on a deployed site.
export async function newSignedOutContext(browser: Browser) {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: test.info().project.use.baseURL,
  });
  await context.route("**", (route) => {
    route.continue({
      headers: {
        ...route.request().headers(),
        "x-cf-skip-token": CF_SKIP_TOKEN,
      },
    });
  });
  return context;
}
