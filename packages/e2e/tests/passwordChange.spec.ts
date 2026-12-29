import { env } from "@repo/env";
import { test, expect, Browser, Page } from "@playwright/test";
import { MongoClient, ObjectId } from "mongodb";
import {
  changePassword,
  submitPasswordChange,
} from "../utils/changePassword";
import { enterJournalPassword } from "../utils/enterJournalPassword";
import { navigate } from "../utils/navigate";
import { newDevice } from "../utils/newDevice";
import { typeInEditor } from "../utils/typeInEditor";
const { MONGO_URI, TEST_USER_EMAIL } = env;

let mongoClient: MongoClient;
let pages: Page[] = [];

test.beforeAll(async () => {
  mongoClient = new MongoClient(MONGO_URI);
  await mongoClient.connect();
});

test.beforeEach(() => {
  test.setTimeout(60 * 1000);
});

test.afterEach(async () => {
  for (const page of pages.splice(0)) await page.context().close();
});

test.afterAll(async () => {
  await mongoClient?.close();
});

const status = (page: Page, name: string) =>
  page.locator(`[data-test="network-${name}"]`);
const editor = (page: Page) => page.locator(".ql-editor");
const listed = (page: Page, text: string) =>
  page.locator('[data-test="JournalList-entry"]', { hasText: text });

async function openDevice(browser: Browser) {
  const page = await newDevice(browser);
  pages.push(page);
  return page;
}

async function goToSettings(page: Page) {
  await navigate(page, "/settings");
  await page.waitForSelector('[data-test="current-password"]');
}

/** Opens the editor for a new entry, writes it and waits until it's synced. */
async function writeEntry(page: Page, text: string) {
  await navigate(page, "/new");
  await typeInEditor(page, text);
  await navigate(page, "/journal");
  const href = await listed(page, text).getAttribute("href");
  const id = new ObjectId(href!.split("/").pop()!);
  const journals = mongoClient.db().collection("Journal");
  await expect.poll(() => journals.countDocuments({ _id: id })).toBe(1);
  return id.toString();
}

/** Checks that the entries are readable for someone who enters the password. */
async function expectReadableOnNewDevice(browser: Browser, texts: string[]) {
  const page = await openDevice(browser);
  await page.goto("/journal");
  for (const text of texts) await expect(listed(page, text)).toHaveCount(1);
  await expect(listed(page, "Unable to decrypt this entry")).toHaveCount(0);
}

/** Lets the page store nothing more about keys, as when the disk is full. */
const fillKeyStorage = (page: Page) =>
  page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "crypto") {
        throw new DOMException("Full", "QuotaExceededError");
      }
      return put.apply(this, args);
    };
  });

test("says in the form that the password wasn't changed if that can't be stored", async ({
  browser,
}) => {
  const page = await openDevice(browser);
  await expect(status(page, "succeeded")).toBeVisible();
  await goToSettings(page);
  await fillKeyStorage(page);
  await submitPasswordChange(page);
  await expect(
    page.getByText("Your password wasn't changed. Something went wrong.")
  ).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await expect(status(page, "succeeded")).toBeVisible();
});

/**
 * Holds back the reply to the page's first pull until the page asks the server
 * to change the password.
 */
async function finishFirstPullDuringChange(page: Page) {
  await page.addInitScript(() => {
    let release: (() => void) | null = null;
    let isHeld = false;

    const addEventListener = WebSocket.prototype.addEventListener;
    WebSocket.prototype.addEventListener = function (type, listener, options) {
      const holdFirstPull = (event) => {
        if (!isHeld && String(event.data).includes('"checkpoint"')) {
          isHeld = true;
          release = () => (listener as EventListener)(event);
          document.documentElement.dataset.pullHeld = "true";
        } else {
          (listener as EventListener)(event);
        }
      };
      const isReply = type === "message" && typeof listener === "function";
      addEventListener.call(
        this,
        type,
        isReply ? holdFirstPull : listener,
        options
      );
    };

    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      send.call(this, data);
      if (release && String(data).includes("changePassword")) {
        release();
        release = null;
        document.documentElement.dataset.pullReleased = "true";
      }
    };
  });
}

// Entries that aren't re-encrypted with the new key can never be read again,
// and one that is stored late with the old key could take the place of another.
test("changing the password during a sync keeps every entry readable", async ({
  browser,
}) => {
  const other = await openDevice(browser);
  const page = await openDevice(browser);
  await expect(status(page, "succeeded")).toBeVisible();
  await page.goto("about:blank");
  // So the page's next pull brings something new.
  const text = `written before the password change ${Date.now()}`;
  await writeEntry(other, text);

  await finishFirstPullDuringChange(page);
  await page.goto("/settings");
  await page.waitForSelector("html[data-pull-held]");
  await changePassword(page);
  await expect(page.locator("html[data-pull-released]")).toHaveCount(1);

  await navigate(page, "/journal");
  await expect(listed(page, text)).toHaveCount(1);
  await expect(status(page, "succeeded")).toBeVisible();
  await expect(listed(page, "Unable to decrypt this entry")).toHaveCount(0);
  await expectReadableOnNewDevice(browser, [text]);
});

test("an edit made offline before the password changed elsewhere is kept, and readable afterwards", async ({
  browser,
}) => {
  const one = await openDevice(browser);
  const other = await openDevice(browser);
  const text = `edited offline ${Date.now()}`;
  const id = await writeEntry(one, text);
  await navigate(one, `/journal/${id}`);
  await expect(editor(one)).toContainText(text);

  await one.context().setOffline(true);
  await typeInEditor(one, "with the old key: ");
  await expect(status(one, "saved")).toBeVisible();

  await goToSettings(other);
  await changePassword(other);

  await one.context().setOffline(false);
  await enterJournalPassword(one);
  await expect(status(one, "succeeded")).toBeVisible();
  await navigate(one, "/journal");
  await expect(listed(one, text)).toContainText("with the old key");
  await navigate(other, "/journal");
  await expect(listed(other, text)).toContainText("with the old key");
  await expectReadableOnNewDevice(browser, [text]);
});

test("changing the password in one of two open tabs works in either tab", async ({
  browser,
}) => {
  const first = await openDevice(browser);
  await expect(status(first, "succeeded")).toBeVisible();
  // The first one is the one that syncs.
  const second = await first.context().newPage();
  await second.goto("/new");
  await expect(status(second, "succeeded")).toBeVisible();

  const texts: string[] = [];
  for (const [tab, otherTab] of [
    [second, first],
    [first, second],
  ]) {
    await goToSettings(tab);
    await changePassword(tab);
    for (const page of [tab, otherTab]) {
      const text = `after change ${texts.length} ${Date.now()}`;
      texts.push(text);
      await writeEntry(page, text);
    }
    for (const page of [tab, otherTab]) {
      await navigate(page, "/journal");
      for (const text of texts) await expect(listed(page, text)).toHaveCount(1);
      await expect(page.locator("#password")).toHaveCount(0);
      await expect(status(page, "succeeded")).toBeVisible();
    }
  }
  await expectReadableOnNewDevice(browser, texts);
});

/**
 * Makes the page hear nothing from the server any more once it has asked for a
 * password change, until restoreConnection().
 */
async function loseReplyToChange(page: Page) {
  await page.addInitScript(() => {
    const sockets = new Set<WebSocket>();
    let isDown = false;

    const addEventListener = WebSocket.prototype.addEventListener;
    WebSocket.prototype.addEventListener = function (type, listener, options) {
      sockets.add(this);
      const isReply = type === "message" && typeof listener === "function";
      const hear = (event) => isDown || (listener as EventListener)(event);
      addEventListener.call(this, type, isReply ? hear : listener, options);
    };

    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (String(data).includes("changePassword")) isDown = true;
      send.call(this, data);
    };

    Object.assign(window, {
      closeConnections: () => sockets.forEach((socket) => socket.close()),
      restoreConnection() {
        isDown = false;
        sockets.forEach((socket) => socket.close());
      },
    });
  });
}

const getSalt = async () => {
  const users = mongoClient.db().collection("User");
  const user = await users.findOne({ email: TEST_USER_EMAIL });
  return user!.salt.toString("base64");
};

const notice = (page: Page) =>
  page.locator('[data-test="password-change-unknown"]');
const success = (page: Page) =>
  page.locator('[data-test="update-password-success"]');
const refused = (page: Page) =>
  page.locator('[data-test="password-change-failed"]');

// The page asks for its salt with the session, which isn't sent on the socket.
const sessionUrl = "**/api/auth/get-session*";

async function loseConnection(page: Page) {
  await page.route(sessionUrl, (route) => route.abort());
  await page.evaluate(() => (window as any).closeConnections());
}

async function restoreConnection(page: Page) {
  await page.unroute(sessionUrl);
  await page.evaluate(() => (window as any).restoreConnection());
}

/**
 * Has the server change the password without the page hearing of it, and leaves
 * the settings page open.
 */
async function changePasswordUnheard(browser: Browser, text: string) {
  const page = await openDevice(browser);
  await writeEntry(page, text);
  await loseReplyToChange(page);
  await page.goto("/settings");
  await expect(status(page, "succeeded")).toBeVisible();

  const oldSalt = await getSalt();
  await submitPasswordChange(page);
  await expect.poll(getSalt).not.toBe(oldSalt);
  return page;
}

/** Checks that the page goes on with the new key, without asking for it. */
async function expectWorksWithNewKey(page: Page) {
  await writeEntry(page, `after the lost reply ${Date.now()}`);
  await expect(page.locator("#password")).toHaveCount(0);
  await expect(status(page, "succeeded")).toBeVisible();
  await expect(listed(page, "Unable to decrypt this entry")).toHaveCount(0);
}

for (const next of ["the connection is back", "the page is reloaded"]) {
  test(`a password change whose reply is lost is known to be done once ${next}`, async ({
    browser,
  }) => {
    const page = await changePasswordUnheard(browser, `lost ${Date.now()}`);
    await loseConnection(page);
    await expect(notice(page)).toBeVisible();
    await expect(success(page)).toHaveCount(0);

    await (next === "the page is reloaded"
      ? page.unroute(sessionUrl).then(() => page.reload())
      : restoreConnection(page));
    await expect(success(page)).toBeVisible({ timeout: 15_000 });
    await expect(notice(page)).toHaveCount(0);
    await expectWorksWithNewKey(page);
  });
}

test("reloading the page before the reply tells that the password was changed", async ({
  browser,
}) => {
  const page = await changePasswordUnheard(browser, `reloaded ${Date.now()}`);
  await page.reload();
  await expect(success(page)).toBeVisible({ timeout: 15_000 });
  await expectWorksWithNewKey(page);
});

test("whoever leaves the settings before the reply still hears how the password change ended", async ({
  browser,
}) => {
  const page = await changePasswordUnheard(browser, `left ${Date.now()}`);
  await navigate(page, "/journal");
  await loseConnection(page);
  await expect(notice(page)).toBeVisible();

  await restoreConnection(page);
  await expect(success(page)).toBeVisible({ timeout: 15_000 });
  await expect(notice(page)).toHaveCount(0);
  await navigate(page, "/trash");
  await expect(page).toHaveURL(/trash/);
  await expect(success(page)).toBeVisible();
  await page.click('[data-test="dismiss-password-change"]');
  await expect(success(page)).toHaveCount(0);
  await navigate(page, "/journal");
  await expect(page).toHaveURL(/journal/);
  await expect(success(page)).toHaveCount(0);
});

test("going offline before the reply tells at once that the password change isn't known", async ({
  browser,
}) => {
  const page = await changePasswordUnheard(browser, `offline ${Date.now()}`);
  await page.context().setOffline(true);
  await expect(notice(page)).toBeVisible({ timeout: 2000 });
  await page.context().setOffline(false);
  await restoreConnection(page);
  await expect(success(page)).toBeVisible({ timeout: 15_000 });
});

/** Tries to change the password in a tab without a connection. */
async function beRefused(page: Page) {
  await goToSettings(page);
  await page.context().setOffline(true);
  await submitPasswordChange(page);
  await expect(refused(page)).toBeVisible();
  await page.context().setOffline(false);
}

test("a tab hears how its password change ended though another tab found out", async ({
  browser,
}) => {
  // The first one is the one that syncs, so it finds the new key.
  const first = await openDevice(browser);
  await expect(status(first, "succeeded")).toBeVisible();
  const second = await first.context().newPage();
  await loseReplyToChange(second);
  await second.goto("/settings");
  await expect(status(second, "succeeded")).toBeVisible();

  const oldSalt = await getSalt();
  await submitPasswordChange(second);
  await expect.poll(getSalt).not.toBe(oldSalt);
  await expect(success(first)).toBeVisible();
  await loseConnection(second);
  await restoreConnection(second);
  await expect(success(second)).toBeVisible({ timeout: 15_000 });
  await second.reload();
  await expect(success(second)).toBeVisible();

  await first.click('[data-test="dismiss-password-change"]');
  await expect(success(first)).toHaveCount(0);
  await expect(success(second)).toHaveCount(0);
  await second.reload();
  await expect(status(second, "succeeded")).toBeVisible();
  await expect(success(second)).toHaveCount(0);
});

test("a tab stops saying that the old password is valid once another tab changes it", async ({
  browser,
}) => {
  const first = await openDevice(browser);
  const second = await first.context().newPage();
  await second.goto("/journal");
  await expect(status(second, "succeeded")).toBeVisible();
  await beRefused(second);
  await goToSettings(first);
  await expect(status(first, "succeeded")).toBeVisible();
  await changePassword(first);
  await expect(refused(second)).toHaveCount(0);
  await expect(success(second)).toBeVisible();
});

test("a device stops saying that the old password is valid once another device changes it", async ({
  browser,
}) => {
  const one = await openDevice(browser);
  const other = await openDevice(browser);
  await beRefused(one);
  await goToSettings(other);
  await changePassword(other);
  await enterJournalPassword(one);
  await expect(refused(one)).toHaveCount(0);
  await expect(success(one)).toHaveCount(0);
});
