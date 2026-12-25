# Notebook Design Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the web app look like a black pocket notebook, with a light and a dark mode.

**Architecture:** Every colour is a CSS variable, set from two SCSS maps (light, and dark under `.dark` on `<html>`). SCSS draws the notebook (page, ruling, ribbon, band, fields) and restyles Quill. Tailwind does layout, with colours that point at the variables, so components need no `dark:` variants. A small inline script sets `.dark` before the first paint.

**Tech Stack:** Next.js 14 (pages router), Tailwind 3, Sass (already in `apps/web`), Quill 2, Vitest, Playwright.

**Spec:** the Design canvas [Journaling Place notebook redesign](https://claude.ai/artifact/KwoHeEdhEXGBkac9SbrCxL), approved 2026-12-25. It's private to its owner. Each task names its boards (`project/<name>.dc.html`); read them for spacing and copy. Where this plan and a board differ, follow the plan.

> **Changed during the build (2026-12-25):** entries sit on plain paper, without ruled lines, at the user's request. Ignore `.ruled`, the ruling and `ruling.spec.ts` below. The canvas still shows the lines.
>
> The `.ribbon` that hung from the top of the page was also removed at the user's request, along with the space kept clear for it. The `.ribbon-tab` beside the current link stays.

## Global Constraints

- **Look only.** Encryption, sync, autosave, risk check and routing don't change. Keep the app's copy, every `data-test`, `id`, `aria-label` and `data-tooltip-html`: the e2e tests use them.
- The window scrolls, not an inner box: `journalGrid.spec.ts` checks `window.scrollY`.
- Colours come only from the tokens in Task 1. No Tailwind palette classes (`gray-`, `indigo-`, …) and no opacity modifiers on tokens (`bg-ink/50` doesn't work with `var()`).
- Three voices: `font-print` (Neuton) for prompts, titles and the model's questions; `font-write` (Literata) for what the user wrote; the system sans for controls.
- The ribbon colour is only for the ribbon and the elastic band. Red is only for errors.
- Buttons, fields and icon buttons are at least 44 px tall. Text contrast is at least 4.5:1.
- Page corners are `3px 18px 18px 3px`; buttons are 6 px.
- No new dependencies. Use pnpm.
- Work on a new branch, `notebook-design`, not on `env-package`. Start from `main` if [tmshkr/journaling.place#43](https://github.com/tmshkr/journaling.place/pull/43) is merged, otherwise from `env-package`.

**Not covered:** emails, the unsubscribe pages, and `/dev/webllm` (which must stay readable).

**Decided here, not on the canvas:** the signed-out home page has no sidebar, so it gets a 24 px strip of cover on the left, then the same page, ribbon and ruled editor. Search matches use `ink` text, because muted text on the dark highlight is too faint.

## Review Focus

1. `localStorage` is blocked or holds a bad value: the app follows the system theme and still loads (Task 2).
2. Search text such as `calm (` or an entry containing HTML: no crash, and the HTML shows as text. Today the first throws and the second is inserted as markup (Task 3).
3. The device switches theme while the app is open: it follows if set to System, and doesn't if set to Light or Dark (Task 2).
4. Headings, lists, code and quotes in one entry: later lines still sit on the ruling (Task 4).
5. A 320 px wide phone with a long prompt and a long unbroken word: nothing scrolls sideways (Task 5).

## Files

| File in `apps/web` | Purpose |
| --- | --- |
| `src/styles/_themes.scss` | The two colour maps |
| `src/styles/notebook.scss` | Variables, notebook classes, buttons and fields |
| `src/styles/entry.scss` | Quill, on ruled paper |
| `src/services/theme.ts` | Reads, saves and applies the appearance |
| `src/components/settings/Appearance.tsx` | The System / Light / Dark control |
| `src/components/NotebookIcon.tsx` | The app's mark |
| `src/components/ClosedNotebook.tsx` | Closed cover, for sign-in and loading |
| `src/utils/highlight.ts` | Splits text into matches, for search results |

Running one e2e file: start the app as "Local e2e" in `CLAUDE.md` describes, then in `packages/e2e` run `pnpm exec playwright test <file>`.

---

### Task 1: Colours, type and notebook classes

**Boards:** `FoundationsColourType`, `FoundationsDetails` (which has the SCSS for `theme`, `.ruled`, `.ribbon` and `.band`).

**Files:**
- Create: `src/styles/_themes.scss`, `src/styles/notebook.scss`, `src/styles/themes.test.ts`
- Modify: `tailwind.config.js`, `src/styles/globals.css`, `src/css.d.ts`, `src/pages/_app.tsx`, `src/pages/_document.tsx`

**Interfaces — produces:**
- A CSS variable and a Tailwind colour per token. In Tailwind, `ink-muted` is `text-ink-muted`, and so on.
- Classes `.cover`, `.page`, `.ruled`, `.ribbon`, `.ribbon-tab`, `.band`, `.field`, `.btn-primary`, `.btn-secondary`; Tailwind `font-print`, `font-write`, `rounded-page`.

| Token | Light | Dark |
| --- | --- | --- |
| `paper` | `#F7F3E5` | `#211F1C` |
| `paper-shade` | `#EDE8D6` | `#2C2A26` |
| `page-edge` | `#DDD8C6` | `#35322D` |
| `page-edge-far` | `#8B8676` | `#55514A` |
| `ink` | `#23221F` | `#E9E4D4` |
| `ink-muted` | `#625E53` | `#A8A293` |
| `rule` | `#D6D4C9` | `#38352F` |
| `pen` | `#1F4F8F` | `#94B8EE` |
| `error` | `#A92A20` | `#F2968B` |
| `highlight` | `#F3DC7C` | `#6B5712` |
| `cover` | `#1C1B1A` | `#0F0F0E` |
| `cover-closed` | `#2B2A28` | `#1D1C1A` |
| `cover-ink` | `#EFEBDD` | `#E9E4D4` |
| `cover-muted` | `#ABA698` | `#A09B8D` |
| `button` | `#1C1B1A` | `#E9E4D4` |
| `button-ink` | `#F7F3E5` | `#1C1B1A` |
| `label` | `#F7F3E5` | `#35322C` |
| `desk` | `#D8D5CA` | `#060606` |
| `ribbon` | `#2F68B4` | `#4F86D1` |
| `scrim` | `rgba(28, 27, 26, 0.55)` | `rgba(0, 0, 0, 0.62)` |

- [ ] **Step 1: Write the failing test** in `themes.test.ts`. Compile `notebook.scss` with `sass.compile`, and read the variables in `:root` and `.dark` into two objects.

```ts
const pairs = [
  ["ink", "paper"], ["ink-muted", "paper"], ["pen", "paper"], ["error", "paper"],
  ["ink", "paper-shade"], ["ink-muted", "paper-shade"], ["ink", "highlight"],
  ["ink", "label"], ["ink-muted", "label"], ["error", "label"],
  ["cover-ink", "cover"], ["cover-muted", "cover"], ["button-ink", "button"],
];
test("both themes define the same tokens", () => {
  expect(Object.keys(dark).sort()).toEqual(Object.keys(light).sort());
});
test.each(themesAndPairs)("%s: %s on %s is readable", (_theme, text, background) => {
  expect(contrast(text, background)).toBeGreaterThanOrEqual(4.5); // WCAG ratio
});
```

- [ ] **Step 2: Run it.** `pnpm exec vitest run --project web themes` → FAIL, no `notebook.scss`.
- [ ] **Step 3: Write `_themes.scss` and `notebook.scss`.**
  - `:root` also sets `color-scheme: light`, and `.dark` sets `dark`.
  - `body`: `paper` background, `ink` text. `:focus-visible`: 2 px `pen` outline, 2 px offset.
  - `.cover`: `cover` background, `cover-ink` text, and the grain `radial-gradient(rgb(255 255 255 / .028) 1px, transparent 1.4px) 0 0 / 5px 5px`.
  - `.page`: `paper`, page corners, shadows `1px 1px 0 page-edge, 3px 3px 0 page-edge-far`, and a 26 px gutter shadow (`rgb(0 0 0 / .16)` to transparent) on the left. Use `overflow: clip`, since `hidden` breaks the sticky search bar.
  - `.ribbon-tab`: 30 × 12 px, notched on its left: `polygon(0 0, 100% 0, 100% 100%, 0 100%, 7px 50%)`.
  - `.field`: transparent, no border except a 1 px `ink-muted` line below, no radius, 44 px tall, 18 px text.
  - Buttons: 44 px tall, 18 px side padding, 15 px semibold. Secondary has a 1 px `ink-muted` border. Disabled is 50% opacity.
- [ ] **Step 4: Wire it up.**
  - `tailwind.config.js`: `darkMode: "class"`, the colours, fonts and radius above, and `borderColor.DEFAULT: "var(--rule)"`.
  - Remove `.neuton` and `.btn-primary` from `globals.css`; replace the `neuton` class with `font-print` where it's used.
  - `css.d.ts`: also declare `*.scss`. Import `notebook.scss` in `_app.tsx` after `globals.css`.
  - `_document.tsx`: `<Html lang="en">`, and load `family=Literata:ital,opsz,wght@0,7..72,400;0,7..72,600;1,7..72,400&family=Neuton:ital,wght@0,400;0,700;1,400&display=swap`.
- [ ] **Step 5: Check.** `pnpm exec vitest run --project web` → PASS. `pnpm --filter web run build` → succeeds.
- [ ] **Step 6: Commit** "Add the notebook's colours, type and classes".

### Task 2: Light, dark and system

**Boards:** `SettingsDesktopLight`, `SettingsDesktopDark` (the Appearance section).

**Files:**
- Create: `src/services/theme.ts`, `src/services/theme.test.ts`, `src/components/settings/Appearance.tsx`, `packages/e2e/tests/appearance.spec.ts`
- Modify: `src/pages/_document.tsx`, `src/pages/_app.tsx`, `src/pages/settings.tsx`

**Interfaces — produces**, in `theme.ts`:

```ts
export type Appearance = "system" | "light" | "dark";
export function parseAppearance(saved: string | null): Appearance; // "system" unless "light" or "dark"
export function isDark(appearance: Appearance, systemIsDark: boolean): boolean;
export function getAppearance(): Appearance;           // "system" if storage can't be read
export function setAppearance(appearance: Appearance): void; // saves if it can, and always applies
export function watchTheme(): () => void; // follows the system and other tabs; returns a cleanup
export const themeScript: string;
```

- [ ] **Step 1: Write the failing unit tests.**

```ts
test.each([[null, "system"], ["", "system"], ["sepia", "system"], ["dark", "dark"], ["light", "light"]])(
  "parseAppearance(%s)", (saved, expected) => expect(parseAppearance(saved)).toBe(expected));
test.each([["system", true, true], ["system", false, false], ["light", true, false], ["dark", false, true]] as const)(
  "isDark(%s, %s)", (appearance, system, expected) => expect(isDark(appearance, system)).toBe(expected));
```

- [ ] **Step 2: Run them.** `pnpm exec vitest run --project web theme.test` → FAIL.
- [ ] **Step 3: Implement `theme.ts`.** The storage key is `appearance`. The script runs alone in `<head>`, so it can't use the functions:

```js
(function () {
  var saved;
  try { saved = localStorage.getItem("appearance"); } catch (e) {}
  var dark = saved === "dark" ||
    (saved !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
})();
```

  Put it in `_document.tsx`'s `<Head>` with `dangerouslySetInnerHTML`, before the stylesheets. Call `watchTheme()` in an effect in `App`.
- [ ] **Step 4: Run the unit tests** → PASS.
- [ ] **Step 5: Add `Appearance.tsx`** as the first section of Settings: heading "Appearance" and a `<fieldset>` of three radio buttons, "System", "Light" and "Dark", with `accent-color: pen`.
- [ ] **Step 6: Write the e2e tests** in `appearance.spec.ts`. Check the class on `<html>`; use `page.emulateMedia({ colorScheme })`.

```ts
test("follows the system by default, including while open");         // light → no .dark; emulate dark → .dark
test("a saved choice beats the system and survives a reload");       // Settings → Light, system dark: no .dark, before and after reload
test("works when localStorage can't be read");                       // addInitScript makes getItem throw: /signin shows "Email", .dark follows the system
```

- [ ] **Step 7: Run them** → PASS. **Commit** "Add dark mode with an appearance setting".

### Task 3: Cover, navigation and search

**Boards:** `Main`, `WriteDesktopDark`, `MenuPhone*`, `SearchPhone*`.

**Files:**
- Create: `src/components/NotebookIcon.tsx`, `src/utils/highlight.ts`, `src/utils/highlight.test.ts`, `packages/e2e/tests/search.spec.ts`
- Modify: `src/components/AppShell.tsx`, `SearchBar.tsx`, `SearchResults.tsx`, `FloatingActionButton.tsx`

**Interfaces — produces:** `highlight(text: string, search: string): { text: string; isMatch: boolean }[]`; `<NotebookIcon className?: string />`.

- [ ] **Step 1: Write the failing tests.**

```ts
const matches = (text, search) => highlight(text, search).filter((p) => p.isMatch).map((p) => p.text);
expect(matches("Calm, calming", "calm")).toEqual(["Calm", "calm"]); // any case, keeps the original
expect(matches("a (b) c", "(b")).toEqual(["(b"]);                  // not a pattern
expect(matches("abc", "")).toEqual([]);
expect(highlight("<b>calm</b>", "calm").map((p) => p.text).join("")).toBe("<b>calm</b>");
```

- [ ] **Step 2: Run** `pnpm exec vitest run --project web highlight` → FAIL. **Implement. Run** → PASS.
- [ ] **Step 3: Restyle `SearchResults`** with `highlight` and `<mark>` (`highlight` background, `ink` text). Remove both `dangerouslySetInnerHTML`. Skip the prompt line when an entry has none.
- [ ] **Step 4: Restyle `AppShell`.**
  - From `md`: a fixed 224 px `.cover` sidebar, and a `.page` with margins `12px 14px 12px 0` and a minimum height of `100vh - 24px`. The sticky search bar is inside the page, on `paper`.
  - Below `md`: the sticky header is `.cover`. The page starts under it with a 16 px top-right corner and a 6 px strip of cover on its right. The drawer is a 290 px `.cover`.
  - The current link gets `aria-current="page"`, `cover-ink`, semibold and a `.ribbon-tab` against the page; the others are `cover-muted`. The brand is `NotebookIcon` and "journaling.place" in Neuton, 24 px.
- [ ] **Step 5: Restyle the new-entry button:** 56 px circle, `button` colours, and `aria-label="Create New Entry"`, which it lacks today.
- [ ] **Step 6: Write `search.spec.ts`:** save an entry `calm (<b>today</b>)`, search `calm (`, and expect a result showing that literal text, with `calm (` in a `<mark>` and no `<b>`.
- [ ] **Step 7: Run** `search`, `main` and `auth` specs → PASS. **Commit** "Put the navigation on the notebook's cover".

### Task 4: Writing an entry

**Boards:** `Main`, `WriteDesktopDark`, `WritePhone*`, `FollowUpPhone*`.

**Files:**
- Create: `src/styles/entry.scss`, `packages/e2e/tests/ruling.spec.ts`
- Modify: `src/components/JournalView.tsx`, `QuillEditor.tsx`, `landing/DemoEditor.tsx`, `FollowUpQuestion.tsx`, `SupportInfo.tsx`, `src/pages/_app.tsx`

**Interfaces — consumes:** Task 1's classes. **Produces:** `.entry`, a wrapper around the toolbar and editor.

- [ ] **Step 1: Write the failing test** `ruling.spec.ts`. Type a line, `# Heading`, `- item`, a code block and a quote, then:

```ts
const heights = await page.locator('[data-test="editor"] .ql-editor > *')
  .evaluateAll((blocks) => blocks.map((block) => block.getBoundingClientRect().height));
for (const height of heights) expect(height % 32).toBeCloseTo(0, 1);
```

- [ ] **Step 2: Run it** → FAIL.
- [ ] **Step 3: Write `entry.scss`,** imported in `_app.tsx`. Prefix every rule with `.entry`: Quill's stylesheet loads later, so equal selectors would lose.
  - `.ql-container`: no border, full page width. `.ql-editor`: `.ruled`, no vertical padding, and side padding that centres a 632 px column (22 px on phones). Remove the inline `fontSize: "15px"`.
  - Text is Literata 18/32 px, 17/32 below `md`. Every block has no vertical margin or padding and a 32 px line height. `h1` is Neuton 28 px and `h2` 23 px. Inline `code` has `line-height: 1`. Code blocks are 14 px on `paper-shade`, in `ink`.
  - `blockquote`: 32 px indent, no border. With `data-author="model"`: Neuton italic 23 px (22 on phones) in `pen`, with a 20 px sparkles icon in the indent, drawn as a mask in `::before`.
  - The placeholder is `ink-muted`, on the first line and aligned with the text.
  - Toolbar: no border, aligned to the column, 44 px buttons, `ink-muted` icons, `pen` when active; its menu is `paper` with `ink` text.
- [ ] **Step 4: Restyle the page.**
  - The prompt is Neuton 36/40 px (27/30 on phones), left-aligned above the toolbar, clear of the ribbon.
  - `.ribbon` hangs from the top of the page: 128 px long and 92 px from the right, or 84 px and 26 px on phones.
  - Date, trash, follow-up controls and support contacts sit below the ruling. "Download" is the primary button. Panels are `paper-shade`. The undecryptable notice is `error` text on `paper-shade`.
  - Tooltips use `cover` and `cover-ink`, through react-tooltip's `--rt-color-info` and `--rt-color-white`.
- [ ] **Step 5: Give the signed-out home page** its cover strip and page, as decided above.
- [ ] **Step 6: Run** `ruling`, `autosave`, `followUpQuestion` and `undecryptable` specs → PASS. **Commit** "Write on ruled paper".

### Task 5: Journal, trash and related entries

**Boards:** `JournalDesktop*`, `JournalPhone*`.

**Files:**
- Modify: `src/components/JournalGrid/index.tsx`, `JournalGrid/columns.tsx`, `OtherEntries.tsx`
- Test: `packages/e2e/tests/appearance.spec.ts`

- [ ] **Step 1: Write the failing test:** at 320 × 700, with an entry that has a long prompt and a 200-character word, `/journal` and that entry both have `document.documentElement.scrollWidth <= 320`.
- [ ] **Step 2: Restyle.** Rows are 68 px on `paper` with a `rule` line; hover is `paper-shade`. The prompt is Neuton 20/26 px in `ink`, one line. The preview is Literata 15/24 in `ink-muted`, or 16/24 in `ink` when there's no prompt. "Unable to decrypt this entry" is italic `error` with a small lock icon. Dates are 14 px (13 on phones) with tabular figures. The sorted header is `ink`, the others `ink-muted`. Paging uses `.btn-secondary`. `OtherEntries` uses the same row styles.
- [ ] **Step 3: Run** `journalGrid` and `appearance` specs → PASS. **Commit** "Restyle the journal list as ruled rows".

### Task 6: Sign-in, dialogs and settings

**Boards:** `SignIn*`, `PasswordPhone*`, `NewEntryPhone*`, `SettingsDesktop*`.

**Files:**
- Create: `src/components/ClosedNotebook.tsx`
- Modify: `src/pages/signin.tsx`, `src/pages/settings.tsx`, `src/components/LoadingScreen.tsx`, `settings/Toggle.tsx`, everything in `components/modals/`, `tailwind.config.js`, `package.json`, `pnpm-lock.yaml`

**Interfaces — produces:** `<ClosedNotebook>{children}</ClosedNotebook>`: the closed cover on the desk, with its children on the label.

- [ ] **Step 1: Build `ClosedNotebook`.** From `md`: 500 px wide, at least 690 px tall, corners `6px 26px 26px 6px`, `cover-closed`, a spine crease 26 px from the left, and `.band` 34 px from the right. On phones the cover fills the screen and the band is 22 px from the right. The label is `label`, with 4 px corners, and is left out when there are no children.
- [ ] **Step 2: Use it** for sign-in, including "Check your email" and errors, and for `LoadingScreen`, whose "Loading..." goes on the label in place of the spinner.
- [ ] **Step 3: Restyle the dialogs.** The backdrop is `scrim`. A dialog is a `.page` without the gutter shadow, with left-aligned Neuton titles. Below `sm`, only `CreateNewEntryModal` is a sheet at the bottom, with corners `0 18px 0 0`; the others are centred. Its choices are 64 px rows with an icon. The password dialog gets a visible "Password" (or "Confirm Password") label, and its warning about losing the password is semibold. "Create Password" may appear only once: the e2e helper looks for that text.
- [ ] **Step 4: Restyle settings:** `.field` inputs, `pen` for the toggle when on and `ink-muted` when off, and `ink` text on `paper-shade` for "Password Updated".
- [ ] **Step 5: Remove `@tailwindcss/forms`,** which paints fields white, from the config and `package.json`, and run `pnpm install`. Then check that every input, select and textarea has its own style, including on `/dev/webllm`.
- [ ] **Step 6: Run** `auth`, `passwordChange`, `undecryptable` and `main` specs → PASS. **Commit** "Close the notebook on sign-in, and restyle dialogs and settings".

### Task 7: Icons, docs and a full check

**Files:** Modify: the icons in `apps/web/public/`, `CLAUDE.md`

- [ ] **Step 1: Replace the icons** (`favicon.ico`, 16, 32, 180, 192 and 512 px) with the black notebook and blue band. Give the cover an ivory outline so it shows on a dark browser tab. Render the PNGs from one SVG with the Playwright already in `packages/e2e`; the `.ico` holds the 32 px PNG.
- [ ] **Step 2: Look for leftovers.** This should list only `/dev/webllm`:

```bash
git grep -nE "(gray|indigo|sky|red|green|yellow)-[0-9]|bg-white|text-white|neuton" apps/web/src
```

- [ ] **Step 3: Document it** in `CLAUDE.md`, as "Design" under Architecture: the tokens and where they live, the three voices, the 32 px line rule for anything added to the editor, the inline theme script, and that the canvas is the reference.
- [ ] **Step 4: Compare with the boards.** Screenshot home, an entry, journal, trash, settings, sign-in, the drawer and each dialog, in light and dark, at 1280 and 390 px wide. Fix differences the plan doesn't explain.
- [ ] **Step 5: Run everything:** `pnpm run lint`, `pnpm run test`, `pnpm run build`, and all the e2e tests against `pnpm run docker:test` → PASS. **Commit** "Replace the app icon and document the design".
