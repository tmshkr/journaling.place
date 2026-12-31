import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { build } from "esbuild";

// Dependencies that are CommonJS expect these, which ES modules don't have.
const banner = `
import { createRequire as __createRequire } from "node:module";
const require = __createRequire(import.meta.url);
const __filename = import.meta.filename;
const __dirname = import.meta.dirname;
`;

/**
 * Bundles a Node program into one file, with everything it needs to run without
 * node_modules. Deletes what was in the output's folder.
 */
export async function bundle({
  entry,
  outfile,
}: {
  entry: string;
  outfile: string;
}) {
  rmSync(dirname(outfile), { recursive: true, force: true });
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    banner: { js: banner },
    logLevel: "info",
  });
}
