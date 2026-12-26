// Light or dark: follows the system, unless the user picked one in Settings.
// The choice is kept on the device, and shown by the class "dark" on <html>.
export type Appearance = "system" | "light" | "dark";

const STORAGE_KEY = "appearance";
const SYSTEM_IS_DARK = "(prefers-color-scheme: dark)";

export function parseAppearance(saved: string | null): Appearance {
  return saved === "light" || saved === "dark" ? saved : "system";
}

export function isDark(appearance: Appearance, systemIsDark: boolean): boolean {
  return appearance === "system" ? systemIsDark : appearance === "dark";
}

// Used when localStorage is blocked, until the page is closed.
let unsavedAppearance: Appearance = "system";

export function getAppearance(): Appearance {
  try {
    return parseAppearance(localStorage.getItem(STORAGE_KEY));
  } catch {
    return unsavedAppearance;
  }
}

export function setAppearance(appearance: Appearance): void {
  unsavedAppearance = appearance;
  try {
    localStorage.setItem(STORAGE_KEY, appearance);
  } catch (err) {
    console.error("Unable to save the appearance", err);
  }
  applyTheme(appearance);
}

function applyTheme(appearance: Appearance): void {
  const systemIsDark = window.matchMedia(SYSTEM_IS_DARK).matches;
  document.documentElement.classList.toggle(
    "dark",
    isDark(appearance, systemIsDark),
  );
}

/** Follows the system's theme and choices made in other tabs. */
export function watchTheme(): () => void {
  const update = () => applyTheme(getAppearance());
  const system = window.matchMedia(SYSTEM_IS_DARK);
  update();
  system.addEventListener("change", update);
  window.addEventListener("storage", update);
  return () => {
    system.removeEventListener("change", update);
    window.removeEventListener("storage", update);
  };
}

// Runs in <head>, so that a dark page is never drawn light first. It runs
// before any other code has loaded, so it can't use the functions above.
export const themeScript = `(function () {
  var saved;
  try { saved = localStorage.getItem("${STORAGE_KEY}"); } catch (e) {}
  var dark = saved === "dark" ||
    (saved !== "light" && matchMedia("${SYSTEM_IS_DARK}").matches);
  document.documentElement.classList.toggle("dark", dark);
})();`;
