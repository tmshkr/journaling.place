import { bundle } from "common/bundle.ts";

process.chdir(import.meta.dirname);
await bundle({ entry: "src/server.ts", outfile: "dist/index.js" });
