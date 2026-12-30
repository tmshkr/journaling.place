// The web app bundles the rest of this package by itself.
import { bundle } from "common/bundle.ts";

process.chdir(import.meta.dirname);
await bundle({
  entry: "prompt-of-the-day.ts",
  outfile: "dist/prompt-of-the-day/index.mjs",
});
