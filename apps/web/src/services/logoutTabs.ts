// Takes a logout to the other tabs. They store what is being typed before the
// entries that aren't synced are counted, and close the entries before the
// database is removed. If the tab in which the user logs out is closed too soon,
// they, or the next page, find out how it ended.
import {
  getAccountUser,
  getSessionId,
  getSessionUser,
  refreshSession,
} from "src/services/authClient";
import { closeJournal } from "src/services/crypto";
import { getStoredSalt } from "src/services/keyring";
import {
  hasLocks,
  tabsWithUnsavedText,
  takeLock,
  thisTab,
  untilReleased,
} from "src/services/locks";
import {
  forgetSignOut,
  isLoggedOut,
  lastLogout,
  noteLogout,
  pendingSignOut,
} from "src/services/logoutMarker";
import { setNotReady } from "src/services/sync/ready";
import { forgetUnsaved, saveTyped } from "src/services/unsaved";
import { store } from "src/store";
import {
  hidePages,
  logoutFailed,
  noteStillSignedIn,
  setRunningElsewhere,
} from "src/store/logout";
import { setWaitingForServer } from "src/store/network";
import { waitOrOnline } from "src/utils/waitOrOnline";

/** How long a tab has to say that it's there. */
const HEARING_TIME = 500;
/** How long a tab has to do what it was asked for. */
const ANSWER_TIME = 4000;
/** Longer than a logout takes before it has succeeded or failed. */
const LOGOUT_TIME = 40_000;
/** How long the server has to say whether there is a session. */
const SESSION_TIME = 5000;
/** After this, the server won't get a sign-out any more that was sent. */
const SIGN_OUT_ARRIVES = 30_000;
/** Held by the tab in which the user logs out, while it's asking the server. */
const LOGOUT_LOCK = "logout";

type Message =
  | { type: "save"; request: string }
  /** `loggedOutAt` is the time in milliseconds. */
  | {
      type: "close";
      request: string;
      loggedOutAt: number;
      /** Tabs with this account's entries stay open. */
      exceptUserId?: string;
    }
  /** A tab is there, and is doing it. */
  | { type: "heard"; request: string; tab: string }
  | { type: "done"; request: string; tab: string; unsavedIds: string[] }
  /** The logout has ended. Tabs that are still there go on as before. */
  | { type: "over" }
  /** A tab was opened, and those that are there say so too. */
  | { type: "hello"; tab: string; isAnswer: boolean }
  | { type: "bye"; tab: string };

let channel: BroadcastChannel | null = null;
const listeners = new Set<(message: Message) => void>();

/** The other tabs, for a browser without locks. A crashed one stays in it. */
export const knownTabs = new Set<string>();

function getChannel() {
  if (channel) return channel;
  channel = new BroadcastChannel("logout");
  channel.onmessage = ({ data }: MessageEvent<Message>) => receive(data);
  return channel;
}

const send = (message: Message) => getChannel().postMessage(message);

function receive(message: Message) {
  switch (message.type) {
    case "save":
    case "close":
      return void answer(message).catch((error) =>
        console.error("Unable to answer another tab", error?.name)
      );
    case "hello":
      knownTabs.add(message.tab);
      if (message.isAnswer) return;
      sendHello({ isAnswer: true });
      return void lookForSession();
    case "bye":
      return void knownTabs.delete(message.tab);
    default:
      listeners.forEach((listen) => listen(message));
  }
}

const sendHello = ({ isAnswer }: { isAnswer: boolean }) =>
  send({ type: "hello", tab: thisTab, isAnswer });

/**
 * If this tab has no session that it can use, looks whether the user has signed
 * in again in the tab that was opened. This one may be the only one that syncs,
 * and would otherwise not notice until the user comes back to it.
 */
async function lookForSession() {
  if (getAccountUser() && !getSessionUser()) await refreshSession();
}

type Question = Extract<Message, { type: "save" | "close" }>;

async function answer(question: Question) {
  const about = { request: question.request, tab: thisTab };
  if (question.type === "close") {
    const { exceptUserId } = question;
    const isKept = exceptUserId && getAccountUser()?.id === exceptUserId;
    const isClosed = isKept || (await closeTab(question.loggedOutAt));
    if (isClosed) send({ ...about, type: "done", unsavedIds: [] });
    return;
  }
  send({ ...about, type: "heard" });
  // Before saving, so that nothing is typed after it.
  store.dispatch(setRunningElsewhere(true));
  void untilOtherLogoutEnds().then(() =>
    store.dispatch(setRunningElsewhere(false))
  );
  const unsavedIds = await saveTyped();
  send({ ...about, type: "done", unsavedIds });
}

const sleep = (time: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, time));

/** Resolves when the logout in another tab has ended, or that tab is gone. */
async function untilOtherLogoutEnds() {
  let listen = (_message: Message) => {};
  const isOver = new Promise<void>((resolve) => {
    listen = ({ type }) => type === "over" && resolve();
  });
  listeners.add(listen);
  const isGone = hasLocks() ? untilReleased(LOGOUT_LOCK) : sleep(LOGOUT_TIME);
  await Promise.race([isOver, isGone]);
  listeners.delete(listen);
}

interface AskOptions {
  /** The tabs to wait for. */
  expected: string[];
  /** Whether to wait for others too, which say that they're there. */
  areOthersExpected: boolean;
}

/** Asks the other tabs for something, and waits for their answers. */
async function ask(
  question: Question,
  { expected, areOthersExpected }: AskOptions
) {
  const { request } = question;
  const tabs = new Set(expected);
  const answers = new Map<string, string[]>();
  let checkAnswers = () => {};
  const isComplete = () => [...tabs].every((tab) => answers.has(tab));

  function listen(message: Message) {
    if (!("request" in message) || message.request !== request) return;
    if (message.type === "heard") tabs.add(message.tab);
    if (message.type === "done") answers.set(message.tab, message.unsavedIds);
    checkAnswers();
  }
  listeners.add(listen);
  send(question);

  if (areOthersExpected) await sleep(HEARING_TIME);
  const answered = new Promise<void>((resolve) => {
    checkAnswers = () => isComplete() && resolve();
    checkAnswers();
  });
  await Promise.race([answered, sleep(ANSWER_TIME)]);
  listeners.delete(listen);
  return { tabs, answers, isComplete: isComplete() };
}

/** The other tabs with typed text that isn't stored, or null without locks. */
async function otherTabsWithText(userId: string | undefined) {
  const tabs = await tabsWithUnsavedText(userId);
  return tabs?.filter((tab) => tab !== thisTab) ?? null;
}

/**
 * Whether another tab has typed text of the user that isn't stored yet, as far
 * as the browser can tell.
 */
export async function hasTextElsewhere(userId: string | undefined) {
  return !!(await otherTabsWithText(userId))?.length;
}

/**
 * Has the other tabs store what is typed in them, and nothing more be typed
 * until the logout has ended.
 *
 * @returns The tabs that are there, the entries with text that they couldn't
 *   store, and whether all of them have answered. One that is too busy or
 *   frozen to say that it's there counts if it has text that isn't stored.
 */
export async function saveInOtherTabs(userId: string | undefined) {
  const withText = await otherTabsWithText(userId);
  const { tabs, answers, isComplete } = await ask(
    { type: "save", request: crypto.randomUUID() },
    { expected: withText ?? [...knownTabs], areOthersExpected: true }
  );
  // Something may have been typed in one just after the first look.
  const silent = ((await otherTabsWithText(userId)) ?? []).filter(
    (tab) => !answers.has(tab)
  );
  return {
    tabs: [...new Set([...tabs, ...silent])],
    unsavedIds: [...answers.values()].flat(),
    isComplete: isComplete && !silent.length,
  };
}

interface CloseOptions {
  /** The account that has signed in, whose tabs stay open. */
  exceptUserId?: string;
}

/**
 * Has the other tabs close the entries and leave, once noteLogout() was called
 * or another account has signed in.
 *
 * @param tabs The tabs to wait for, as saveInOtherTabs() found them.
 * @returns Whether all of them have closed the entries.
 */
export async function closeOtherTabs(
  tabs: string[],
  { exceptUserId }: CloseOptions = {}
) {
  const request = crypto.randomUUID();
  const { isComplete } = await ask(
    { type: "close", request, loggedOutAt: Date.now(), exceptUserId },
    { expected: tabs, areOthersExpected: false }
  );
  return isComplete;
}

/** The user logs out in this tab, which `auth.ts` closes. */
let isLoggingOut = false;
/** The session was found to be over meanwhile, by checkForLogout(). */
let isSessionOver = false;
/** A logout has closed this page, which mustn't be shown again. */
let hasLeft = false;
let closing: Promise<boolean> | null = null;

interface RunOptions {
  /** How many milliseconds to wait if another one is under way. */
  timeout?: number;
}

/**
 * Runs a logout in this tab, or what takeOverKeys() does like one. Only one runs
 * at a time in all tabs. If the one before it logs the user out, this tab closes
 * instead.
 *
 * What this tab ignores meanwhile is looked at when it's over. If the user is
 * logged out by then, because another tab found that out, this one closes too.
 *
 * @returns False if it didn't run, because another one took longer.
 */
export async function runLogout(
  task: () => Promise<void>,
  { timeout = 1000 }: RunOptions = {}
) {
  const release = await takeLock(LOGOUT_LOCK, timeout);
  if (!release) return false;
  if (hasLeft || closing || isLoggedOut()) {
    release();
    checkLogout();
    return true;
  }
  isLoggingOut = true;
  try {
    await task();
  } finally {
    isLoggingOut = false;
    release();
    send({ type: "over" });
    checkAfterLogout();
  }
  return true;
}

/**
 * Notes, during a logout, that the server has a session after all, because the
 * user has signed in again. If it can't be read later on, this tab would
 * otherwise go by what checkForLogout() found before.
 */
export function noteSessionFound() {
  isSessionOver = false;
}

function checkAfterLogout() {
  // Unless the user has signed in again.
  const isOver = isSessionOver && !getSessionId();
  isSessionOver = false;
  if (isOver && !hasLeft) {
    void checkForLogout().catch((error) =>
      console.error("Unable to check for a logout", error?.name)
    );
  } else checkLogout();
}

/** Loads the home page, so that nothing decrypted stays in memory. */
export function leavePage() {
  hasLeft = true;
  // Or the browser would ask whether to leave the page.
  forgetUnsaved();
  // In place of this page, so that Back doesn't lead to it.
  window.location.replace("/");
}

/**
 * Closes the entries in this tab, and leaves the page. Resolves with whether
 * the entries were closed.
 */
function closeTab(loggedOutAt: number) {
  closing ??= closeAndLeave(loggedOutAt);
  return closing;
}

async function closeAndLeave(loggedOutAt: number) {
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
  // After the answer to the tab that logs out, which this returns to.
  setTimeout(leavePage);
  return isClosed;
}

/**
 * How a sign-out ended:
 * - `loggedOut`: nobody is signed in.
 * - `settled`: another tab has found out that the user is logged out.
 * - `signedIn`: the session is still there. That can change until
 *   pendingSignOut() is null, because the server may get the sign-out later.
 * - `replaced`: that session is gone, and someone has signed in since.
 * - `unknown`: the server doesn't answer.
 */
export type SignOutOutcome =
  | "loggedOut"
  | "settled"
  | "signedIn"
  | "replaced"
  | "unknown";

/** Asks the server how a sign-out ended. */
export async function askAboutSignOut(): Promise<SignOutOutcome> {
  const isFresh = await refreshSession({ timeout: SESSION_TIME });
  if (isLoggedOut()) return "settled";
  if (!isFresh) return "unknown";
  const sessionId = getSessionId();
  if (!sessionId) return "loggedOut";
  const pending = pendingSignOut();
  // Another tab has found that it won't happen any more.
  if (!pending) return "signedIn";
  if (sessionId !== pending.sessionId) return "replaced";
  if (Date.now() - pending.at >= SIGN_OUT_ARRIVES) forgetSignOut();
  return "signedIn";
}

let following: Promise<void> | null = null;
/** settleSignOut() is finding that out for this page. */
let isSettling = false;

/**
 * Finds out how a sign-out ended, for a tab with open entries, which it closes
 * if the user is logged out. If someone has signed in since, that is for the
 * page to settle on which they did, before it uses any key.
 */
function followSignOut() {
  following ??= untilSignOutIsKnown().finally(() => (following = null));
  return following;
}

async function untilSignOutIsKnown() {
  let isUserTold = false;
  for (let delay = 1000; pendingSignOut(); delay = Math.min(delay * 2, 30_000)) {
    await untilReleased(LOGOUT_LOCK);
    if (!pendingSignOut()) break;
    const outcome = await askAboutSignOut();
    if (isLoggingOut) {
      // The user tries again, and the answer is about the time before.
      while (isLoggingOut) await sleep(1000);
      continue;
    }
    if (hasLeft || closing) return;
    if (outcome === "settled") return checkLogout();
    if (outcome === "loggedOut" && pendingSignOut()) {
      noteLogout();
      await closeTab(lastLogout());
      return;
    }
    if (outcome === "unknown" && !isUserTold) {
      isUserTold = true;
      store.dispatch(logoutFailed("server"));
    }
    if (!pendingSignOut()) break;
    await waitOrOnline(outcome === "unknown" ? delay : SIGN_OUT_ARRIVES);
  }
  // Without the note, the server won't do it any more, or it has.
  if (!isLoggedOut() && getSessionId()) store.dispatch(noteStillSignedIn());
}

/**
 * Finds out how a sign-out ended, for a page that hasn't opened the entries
 * yet. It resolves once that is known, so that they aren't shown to someone who
 * believes to be logged out. needsCleanup() then says whether they are.
 */
export async function settleSignOut() {
  isSettling = true;
  let isWaiting = false;
  for (let delay = 1000; pendingSignOut(); delay = Math.min(delay * 2, 30_000)) {
    await untilReleased(LOGOUT_LOCK);
    if (!pendingSignOut()) break;
    const outcome = await askAboutSignOut();
    const isOver = outcome === "loggedOut" || outcome === "replaced";
    // Without the note, the session has only expired.
    if (isOver && pendingSignOut()) noteLogout({ isPageUnaffected: true });
    if (outcome === "signedIn" && pendingSignOut()) void followSignOut();
    if (outcome !== "unknown") break;
    isWaiting = true;
    store.dispatch(setWaitingForServer(true));
    await waitOrOnline(delay);
  }
  isSettling = false;
  if (isWaiting) store.dispatch(setWaitingForServer(false));
}

/** Closes this tab if the user is logged out, or finds out whether they are. */
function checkLogout() {
  // auth.ts closes this tab, or checkAfterLogout() looks again.
  if (isLoggingOut || hasLeft) return;
  if (isLoggedOut()) void closeTab(lastLogout());
  else if (pendingSignOut() && !isSettling) void followSignOut();
}

/**
 * Closes this tab's entries when the user logs out in another one, also if this
 * one was frozen then.
 */
export function watchLogouts() {
  sendHello({ isAnswer: false });
  window.addEventListener("storage", checkLogout);
  window.addEventListener("pageshow", ({ persisted }) => {
    // Back has brought back a page that a logout closed, with its memory.
    if (persisted && hasLeft) return window.location.reload();
    if (persisted) sendHello({ isAnswer: false });
    // A page that is loading settles a pending sign-out itself.
    if (persisted || isLoggedOut()) checkLogout();
  });
  window.addEventListener("pagehide", () =>
    send({ type: "bye", tab: thisTab })
  );
  document.addEventListener("visibilitychange", checkLogout);
  document.addEventListener("resume", checkLogout);
}

/**
 * Closes this tab if its session ended because the user logged out, and not
 * because it has expired.
 */
export async function checkForLogout() {
  if (isLoggingOut) {
    isSessionOver = true;
    return;
  }
  if (isLoggedOut()) await closeTab(lastLogout());
  else if (pendingSignOut()) {
    noteLogout();
    await closeTab(lastLogout());
  }
  // A tab with an older version of the app only removes the keys.
  else if (!(await getStoredSalt())) await closeTab(Date.now());
}
