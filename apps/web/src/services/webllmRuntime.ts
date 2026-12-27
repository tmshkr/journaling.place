import type { AppConfig } from "@mlc-ai/web-llm";
import runtime from "./webllmRuntime.json";

// Points WebLLM at this site's copies of the models' runtime files, instead of
// GitHub's, which are sometimes unavailable. webllmRuntime.json lists them, and
// scripts/download-webllm-runtime.mjs puts them in public/webllm.
export function withOwnRuntime(config: AppConfig, origin: string): AppConfig {
  return {
    ...config,
    model_list: config.model_list.map((model) => {
      const file = model.model_lib.split("/").pop()!;
      if (!(file in runtime.sha256)) return model;
      return {
        ...model,
        model_lib: `${origin}/webllm/${runtime.version}/${file}`,
      };
    }),
  };
}
