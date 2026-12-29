// The colours' names. Their values, for light and dark, are in
// src/styles/_themes.scss. Opacity modifiers don't work with them (bg-ink/50).
const tokens = [
  "paper",
  "paper-shade",
  "page-edge",
  "page-edge-far",
  "ink",
  "ink-muted",
  "rule",
  "pen",
  "error",
  "highlight",
  "cover",
  "cover-closed",
  "cover-ink",
  "cover-muted",
  "button",
  "button-ink",
  "label",
  "desk",
  "ribbon",
  "scrim",
];

const plugin = require("tailwindcss/plugin");

/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: "class",
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx}",
    "./src/components/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      borderColor: {
        DEFAULT: "var(--rule)",
      },
      borderRadius: {
        page: "3px 18px 18px 3px",
      },
      colors: Object.fromEntries(
        tokens.map((token) => [token, `var(--${token})`]),
      ),
      container: {
        center: true,
      },
      fontFamily: {
        print: ["Neuton", "serif"], // prompts, titles, the model's questions
        write: ["Literata", "serif"], // what the user wrote
      },
    },
  },
  plugins: [
    // They can't be screens, because Tailwind then has no max-md any more.
    plugin(({ addVariant }) => {
      // A phone that is too low for the explanation above two texts, held either
      // way. Only ReviewVersions.tsx and its dialog need it.
      addVariant(
        "short",
        "@media (max-width: 767.98px) and (max-height: 640px)",
      );
      // Only sideways, and after "short", so that it wins. ReviewVersions.tsx
      // has the same query.
      addVariant(
        "sideways",
        "@media (max-width: 767.98px) and (max-height: 480px)",
      );
    }),
  ],
};
