import { prebuiltAppConfig } from "@mlc-ai/web-llm";
import { expect, test } from "vitest";
import { models } from "./webllm";
import { withOwnRuntime } from "./webllmRuntime";
import runtime from "./webllmRuntime.json";

const origin = "https://journaling.example";
const findModel = (config: typeof prebuiltAppConfig, id: string) =>
  config.model_list.find(({ model_id }) => model_id === id)!;

// The models in followUpQuestion.ts.
const offeredIds = [models["Llama 3.2 1B"], models["Llama 3.2 3B"]].flatMap(
  ({ f16, f32 }) => [f16, f32],
);

test.each(offeredIds)("%s gets its runtime from this site", (id) => {
  const original = findModel(prebuiltAppConfig, id);
  const own = findModel(withOwnRuntime(prebuiltAppConfig, origin), id);
  const file = original.model_lib.split("/").pop()!;

  expect(own).toEqual({
    ...original,
    model_lib: `${origin}/webllm/${runtime.version}/${file}`,
  });
  expect(runtime.sha256).toHaveProperty([file]);
  // Fails after an upgrade of WebLLM that needs newer files.
  expect(original.model_lib).toContain(`/${runtime.version}/base/`);
});

test("other models keep WebLLM's own address", () => {
  const id = models["SmolLM2 360M"].f16;
  expect(findModel(withOwnRuntime(prebuiltAppConfig, origin), id)).toEqual(
    findModel(prebuiltAppConfig, id),
  );
});
