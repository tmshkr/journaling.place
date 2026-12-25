// Downloads the AI models' runtime files that the web app serves, as listed in
// apps/web/src/services/webllmRuntime.json. Keeps the files it already has.
// With --optional, a failure is only a warning: just the follow-up questions
// need them.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

const MAX_ATTEMPTS = 6;
const root = new URL("../", import.meta.url);
const { commit, version, sha256 } = JSON.parse(
  await readFile(
    new URL("apps/web/src/services/webllmRuntime.json", root),
    "utf8",
  ),
);
const source = `https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/${commit}/web-llm-models/${version}/base/`;
const target = new URL(`apps/web/public/webllm/${version}/`, root);

const matches = (data, hash) =>
  createHash("sha256").update(data).digest("hex") === hash;

async function isDownloaded(file, hash) {
  try {
    return matches(await readFile(new URL(file, target)), hash);
  } catch {
    return false;
  }
}

// GitHub sometimes refuses a request and accepts the next one.
async function fetchFile(file, hash) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(source + file, {
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = Buffer.from(await response.arrayBuffer());
      if (!matches(data, hash)) throw new Error("wrong checksum");
      return data;
    } catch (err) {
      if (attempt === MAX_ATTEMPTS) {
        throw new Error(`Unable to download ${file}: ${err.message}`);
      }
      await sleep(2 ** attempt * 500);
    }
  }
}

async function download([file, hash]) {
  if (await isDownloaded(file, hash)) return;
  const data = await fetchFile(file, hash);
  // Renamed once it's complete, so the app never serves half a file.
  const partial = new URL(`${file}.partial`, target);
  await writeFile(partial, data);
  await rename(partial, new URL(file, target));
  console.log(`Downloaded ${file}`);
}

try {
  await mkdir(target, { recursive: true });
  await Promise.all(Object.entries(sha256).map(download));
} catch (err) {
  if (!process.argv.includes("--optional")) throw err;
  console.warn(`${err.message}. Follow-up questions won't work without it.`);
}
