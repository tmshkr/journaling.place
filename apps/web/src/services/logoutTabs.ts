// Takes a logout to the other tabs. They store what is being typed before the
// entries that aren't synced are counted, and close the entries before the
// database is removed.
import { closeJournal } from "src/services/crypto";
import { getStoredSalt } from "src/services/keyring";
import { isLoggedOut, lastLogout } from "src/services/logoutMarker";
import { setNotReady } from "src/services/sync/ready";
import { forgetUnsaved, saveTyped } from "src/services/unsaved";
import { store } from "src/store";
import { hidePages } from "src/store/logout";

/** How long a tab has to say that it's there. */
const HEARING_TIME = 500;
/** How long a tab has to do what it was asked for. */
const ANSWER_TIME = 4000;

type Message =
  | { type: "save"; request: string }
  /** `loggedOutAt` is the time in milliseconds. */
  | { type: "close"; request: string; loggedOutAt: number }
  /** A tab is there, and is doing it. */
  | { type: "heard"; request: string; tab: string }
  | { type: "done"; request: string; tab: string; unsavedIds: string[] };

const thisTab = crypto.randomUUID();
let channel: BroadcastChannel | null = null;
const listeners = new Set<(message: Message) => void>();

function getChannel() {
  if (channel) return channel;
  channel = new BroadcastChannel("logout");
  channel.onmessage = ({ data }: MessageEvent<Message>) => {
    if (data.type === "save" || data.type === "close") {
      answer(data).catch((error) =>
        console.error("Unable to answer another tab", error?.name)
      );
    } else listeners.forEach((listen) => listen(data));
  };
  return channel;
}

const send = (message: Message) => getChannel().postMessage(message);

type Question = Extract<Message, { type: "save" | "close" }>;

async function answer(question: Question) {
  const about = { request: question.request, tab: thisTab };
  if (question.type === "close") {
    const isClosed = await closeTab(question.loggedOutAt);
    if (isClosed) send({ ...about, type: "done", unsavedIds: [] });
    return;
  }
  send({ ...about, type: "heard" });
  const unsavedIds = await saveTyped();
  send({ ...about, type: "done", unsavedIds });
}

const sleep = (time: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, time));

/** Asks the other tabs for something, and waits for those that it expects. */
async function ask(question: Question, knownTabs?: string[]) {
  const { request } = question;
  const expected = new Set(knownTabs);
  const answers = new Map<string, string[]>();
  let checkAnswers = () => {};
  const isComplete = () => [...expected].every((tab) => answers.has(tab));

  function listen(message: Message) {
    if (message.request !== request) return;
    if (message.type === "heard") expected.add(message.tab);
    if (message.type === "done") answers.set(message.tab, message.unsavedIds);
    checkAnswers();
  }
  listeners.add(listen);
  send(question);

  if (!knownTabs) await sleep(HEARING_TIME);
  const answered = new Promise<void>((resolve) => {
    checkAnswers = () => isComplete() && resolve();
    checkAnswers();
  });
  await Promise.race([answered, sleep(ANSWER_TIME)]);
  listeners.delete(listen);
  return {
    tabs: [...expected],
    unsavedIds: [...answers.values()].flat(),
    isComplete: isComplete(),
  };
}

/**
 * Has the other tabs store what is typed in them.
 *
 * @returns The tabs that are there, the entries with text that they couldn't
 *   store, and whether all of them have answered.
 */
export function saveInOtherTabs() {
  return ask({ type: "save", request: crypto.randomUUID() });
}

/**
 * Has the other tabs close the entries and reload, once noteLogout() was
 * called.
 *
 * @param tabs The tabs to wait for, as saveInOtherTabs() found them.
 * @returns Whether all of them have closed the entries.
 */
export async function closeOtherTabs(tabs: string[]) {
  isLoggingOut = true;
  const request = crypto.randomUUID();
  const question = { type: "close", request, loggedOutAt: Date.now() } as const;
  return (await ask(question, tabs)).isComplete;
}

/** The user logs out in this tab, which `auth.ts` closes. */
let isLoggingOut = false;
let closing: Promise<boolean> | null = null;

/**
 * Closes the entries in this tab, and loads the home page, so that nothing
 * decrypted stays in memory. Resolves with whether the entries were closed.
 */
function closeTab(loggedOutAt: number) {
  closing ??= closeAndReload(loggedOutAt);
  return closing;
}

async function closeAndReload(loggedOutAt: number) {
  // The tab that logs out may have removed the database if this one didn't
  // answer, and writing would create it again. An editor saves when it closes.
  const isLate = Date.now() - loggedOutAt > ANSWER_TIME;
  if (isLate) {
    setNotReady();
    forgetUnsaved();
  }
  // Before anything that takes time, so that no entry can be seen.
  store.dispatch(hidePages());
  const close = async () => {
    if (!isLate) await saveTyped();
    await closeJournal();
    return true;
  };
  const isClosed = await Promise.race([
    close().catch((error) => {
      console.error("Unable to close the entries", error?.name);
      return false;
    }),
    sleep(ANSWER_TIME).then(() => false),
  ]);
  // Or the browser would ask whether to leave the page.
  forgetUnsaved();
  // After the answer to the tab that logs out, which this returns to.
  setTimeout(() => window.location.assign("/"));
  return isClosed;
}

/**
 * Closes this tab's entries when the user logs out in another one, also if this
 * one was frozen then.
 */
export function watchLogouts() {
  getChannel();
  const check = () => {
    if (isLoggedOut() && !isLoggingOut) void closeTab(lastLogout());
  };
  window.addEventListener("storage", check);
  window.addEventListener("pageshow", check);
  document.addEventListener("visibilitychange", check);
  document.addEventListener("resume", check);
}

/**
 * Closes this tab if its session ended because the user logged out, and not
 * because it has expired.
 */
export async function checkForLogout() {
  if (isLoggingOut) return;
  if (isLoggedOut()) await closeTab(lastLogout());
  // A tab with an older version of the app only removes the keys.
  else if (!(await getStoredSalt())) await closeTab(Date.now());
}
