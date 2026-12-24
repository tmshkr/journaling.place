import { WebWorkerMLCEngineHandler } from "@mlc-ai/web-llm";

// Runs the model off the main thread. src/services/webllm.ts talks to it.
const handler = new WebWorkerMLCEngineHandler();

self.onmessage = (message: MessageEvent) => handler.onmessage(message);
