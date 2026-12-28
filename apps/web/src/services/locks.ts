// Web Locks, which tell a tab what another one is doing even if that one is too
// busy or frozen to answer. The browser releases them when a tab is closed or
// crashes. Every function also works in a browser without them.

/** The name of this tab in locks and messages to other tabs. */
export const thisTab = crypto.randomUUID();

const getLocks = () =>
  typeof navigator === "undefined" ? undefined : navigator.locks;

/** Whether the browser has locks. If not, nothing is known about other tabs. */
export const hasLocks = () => !!getLocks();

/**
 * Holds a lock from now on.
 *
 * @returns A function that releases it.
 */
export function holdLock(name: string) {
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  getLocks()
    ?.request(name, () => released)
    .catch((error) => console.error("Unable to hold a lock", error?.name));
  return release;
}

/**
 * Takes a lock that only one tab can have.
 *
 * @param timeout How many milliseconds to wait for it.
 * @returns A function that releases it, or null if another tab has it.
 */
export function takeLock(name: string, timeout: number) {
  return new Promise<(() => void) | null>((resolve) => {
    const locks = getLocks();
    if (!locks) return resolve(() => {});
    const waiting = new AbortController();
    const timer = setTimeout(() => waiting.abort(), timeout);
    locks
      .request(name, { signal: waiting.signal }, () => {
        clearTimeout(timer);
        return new Promise<void>((release) => resolve(release));
      })
      // Without locks, it's better to go on than never to log out.
      .catch((error) =>
        resolve(error?.name === "AbortError" ? null : () => {})
      );
  });
}

/** Resolves once no tab holds the lock. At once in a browser without locks. */
export async function untilReleased(name: string) {
  await getLocks()
    ?.request(name, { mode: "shared" }, () => {})
    .catch(() => {});
}

/** The names of the locks that are held in any tab, or null without locks. */
async function lockNames() {
  const { held = [], pending = [] } = (await getLocks()?.query()) ?? {};
  return hasLocks()
    ? [...held, ...pending].map(({ name }) => name as string)
    : null;
}

/** Whether any tab holds the lock, as far as this browser can tell. */
export async function isLockHeld(name: string) {
  return !!(await lockNames())?.includes(name);
}

const UNSAVED_TEXT = "unsaved-text";

interface UnsavedLock {
  userId: string | undefined;
  tab: string;
}

/** The lock of a tab that has typed text which isn't stored yet. */
export const unsavedLockName = ({ userId, tab }: UnsavedLock) =>
  [UNSAVED_TEXT, userId, tab].join("/");

/**
 * The tabs, this one included, that have typed text of an account which isn't
 * stored yet.
 *
 * @returns Null in a browser without locks, where that can't be told.
 */
export async function tabsWithUnsavedText(userId: string | undefined) {
  const names = await lockNames();
  const prefix = unsavedLockName({ userId, tab: "" });
  if (!names) return null;
  const tabs = names
    .filter((name) => name.startsWith(prefix))
    .map((name) => name.slice(prefix.length));
  return [...new Set(tabs)];
}
