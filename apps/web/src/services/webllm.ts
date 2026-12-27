// In-browser text generation with WebLLM. The prompt and the output
// never leave the device; only the model's own files are downloaded.
import type {
  ChatCompletionMessageParam,
  CompletionUsage,
  InitProgressReport,
  WebWorkerMLCEngine,
} from "@mlc-ai/web-llm";
import { withOwnRuntime } from "./webllmRuntime";

// The f16 builds need less memory, but only run on GPUs with "shader-f16".
export const models = {
  "SmolLM2 360M": {
    f16: "SmolLM2-360M-Instruct-q4f16_1-MLC",
    f32: "SmolLM2-360M-Instruct-q4f32_1-MLC",
  },
  "Llama 3.2 1B": {
    f16: "Llama-3.2-1B-Instruct-q4f16_1-MLC",
    f32: "Llama-3.2-1B-Instruct-q4f32_1-MLC",
  },
  "Llama 3.2 3B": {
    f16: "Llama-3.2-3B-Instruct-q4f16_1-MLC",
    f32: "Llama-3.2-3B-Instruct-q4f32_1-MLC",
  },
};

export type ModelName = keyof typeof models;

let engine: WebWorkerMLCEngine | null = null;
let worker: Worker | null = null;

export class LoadingCancelledError extends Error {}
let loadedModel: ModelName | null = null;
let cancelLoading: (() => void) | null = null;

// Imported on demand, to keep WebLLM out of the main bundle.
async function importWebLLM() {
  const webLLM = await import("@mlc-ai/web-llm");
  const appConfig = withOwnRuntime(webLLM.prebuiltAppConfig, location.origin);
  return { ...webLLM, appConfig };
}

async function getModelId(name: ModelName): Promise<string> {
  const gpu = (navigator as any).gpu;
  if (!gpu) {
    throw new Error(
      window.isSecureContext
        ? "This browser doesn't support WebGPU"
        : "WebGPU needs HTTPS or localhost",
    );
  }
  const adapter = await gpu.requestAdapter();
  if (!adapter) {
    throw new Error("WebGPU is supported, but no GPU is available");
  }
  return models[name][adapter.features.has("shader-f16") ? "f16" : "f32"];
}

export const isModelLoaded = (name: ModelName) => loadedModel === name;

export async function isModelDownloaded(name: ModelName): Promise<boolean> {
  const modelId = await getModelId(name);
  const { hasModelInCache, appConfig } = await importWebLLM();
  return hasModelInCache(modelId, appConfig);
}

// Rejects with LoadingCancelledError if unload() is called before it's ready.
export async function loadModel(
  name: ModelName,
  onProgress: (report: InitProgressReport) => void,
): Promise<{ modelId: string; wasCached: boolean }> {
  await unload();
  const interrupted = new Promise<never>((_, reject) => {
    cancelLoading = () => reject(new LoadingCancelledError());
  });
  // Handled by the races below, but it may also reject between them.
  interrupted.catch(() => {});

  const modelId = await Promise.race([getModelId(name), interrupted]);
  const { CreateWebWorkerMLCEngine, hasModelInCache, appConfig } =
    await Promise.race([importWebLLM(), interrupted]);
  const wasCached = await Promise.race([
    hasModelInCache(modelId, appConfig),
    interrupted,
  ]);

  const newWorker = new Worker(new URL("./webllm.worker.ts", import.meta.url));
  worker = newWorker;

  // WebLLM's promise never settles if the worker itself fails.
  const workerFailure = new Promise<never>((_, reject) => {
    newWorker.onerror = (event) =>
      reject(new Error(event.message || "The WebLLM worker failed"));
  });
  try {
    engine = await Promise.race([
      CreateWebWorkerMLCEngine(newWorker, modelId, {
        appConfig,
        initProgressCallback: onProgress,
      }),
      workerFailure,
      interrupted,
    ]);
  } catch (err) {
    // After a cancelled load, a newer one may already have its own worker.
    if (worker === newWorker) await unload();
    throw err;
  }

  loadedModel = name;
  cancelLoading = null;
  return { modelId, wasCached };
}

export async function countTokens(text: string): Promise<number> {
  if (!engine) throw new Error("Load a model first");
  return (await engine.tokenize(text)).length;
}

// Cuts text to the model's last `limit` tokens.
export async function keepLastTokens(
  text: string,
  limit: number,
): Promise<string> {
  if (!engine) throw new Error("Load a model first");
  const tokens = await engine.tokenize(text);
  return tokens.length > limit
    ? engine.decodeTokens(tokens.slice(-limit))
    : text;
}

// Yields text as it's generated, and returns WebLLM's own usage stats.
export async function* generate(
  messages: ChatCompletionMessageParam[],
  maxTokens = 200,
): AsyncGenerator<string, CompletionUsage | undefined> {
  if (!engine) throw new Error("Load a model first");

  const chunks = await engine.chat.completions.create({
    messages,
    max_tokens: maxTokens,
    stream: true,
    stream_options: { include_usage: true },
  });

  let usage: CompletionUsage | undefined;
  for await (const chunk of chunks) {
    const text = chunk.choices[0]?.delta.content;
    if (text) yield text;
    if (chunk.usage) usage = chunk.usage;
  }
  return usage;
}

export async function unload() {
  const [oldEngine, oldWorker] = [engine, worker];
  engine = null;
  worker = null;
  loadedModel = null;
  cancelLoading?.();
  cancelLoading = null;
  try {
    await oldEngine?.unload();
  } catch (err) {
    // An engine that ran out of GPU memory can't unload itself.
    console.warn("WebLLM didn't unload cleanly", err);
  }
  // Ending the worker is what reliably gives its memory back.
  oldWorker?.terminate();
}

export async function deleteCachedModels() {
  await unload();
  const { deleteModelAllInfoInCache, hasModelInCache, appConfig } =
    await importWebLLM();
  for (const { f16, f32 } of Object.values(models)) {
    for (const modelId of [f16, f32]) {
      if (await hasModelInCache(modelId, appConfig)) {
        await deleteModelAllInfoInCache(modelId, appConfig);
      }
    }
  }
}
