import { test, expect } from "@playwright/test";
import runtime from "../../../apps/web/src/services/webllmRuntime.json";
import { createHash } from "node:crypto";

test("the app serves the AI models' runtime files", async ({ request }) => {
  for (const [file, sha256] of Object.entries(runtime.sha256)) {
    const response = await request.get(`/webllm/${runtime.version}/${file}`);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toBe("application/wasm");
    expect(response.headers()["cache-control"]).toContain("immutable");
    const hash = createHash("sha256").update(await response.body());
    expect(hash.digest("hex")).toBe(sha256);
  }
});
