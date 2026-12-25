// Bundles the server into dist, with everything it needs to run there without
// node_modules. ncc can't be used, because it rejects imports of .ts files.
import { copyFileSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { build } from "esbuild";

// Dependencies that are CommonJS expect these, which ES modules don't have.
const banner = `
import { createRequire as __createRequire } from "node:module";
const require = __createRequire(import.meta.url);
const __filename = import.meta.filename;
const __dirname = import.meta.dirname;
`;

process.chdir(import.meta.dirname);
rmSync("dist", { recursive: true, force: true });

await build({
  entryPoints: ["src/server.ts"],
  outfile: "dist/index.js",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  banner: { js: banner },
  logLevel: "info",
});

// Prisma's client looks for its query engine and schema next to the bundle.
const require = createRequire(import.meta.url);
const prismaPackage = dirname(require.resolve("@prisma/client/package.json"));
const generatedClient = join(prismaPackage, "../../.prisma/client");
for (const file of readdirSync(generatedClient)) {
  if (file.startsWith("libquery_engine") || file === "schema.prisma") {
    copyFileSync(join(generatedClient, file), join("dist", file));
  }
}
