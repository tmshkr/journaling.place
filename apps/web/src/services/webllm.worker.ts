import { WebWorkerMLCEngineHandler } from "@mlc-ai/web-llm";

// Runs the model off the main thread. src/services/webllm.ts talks to it.
const handler = new WebWorkerMLCEngineHandler();

// WebLLM splits its input into chunks of up to 1024 tokens and queues them all
// without waiting for the GPU, which frees no memory until the queue is done.
// On an iPhone that runs out of memory after a few hundred words. Smaller
// chunks, each finished before the next is queued, avoid that.
//
// WebLLM has no option for this, so it changes private members of its
// pipelines. package.json pins the exact version because of it: after an
// upgrade, test a long entry on an iPhone again.
const PREFILL_CHUNK_SIZE = 256;
const limitedPipelines = new WeakSet();

function limitPrefillMemory() {
  const pipelines = (handler.engine as any).loadedModelIdToPipeline;
  for (const pipeline of pipelines.values()) {
    if (limitedPipelines.has(pipeline)) continue;
    limitedPipelines.add(pipeline);

    const embedAndForward = pipeline.embedAndForward.bind(pipeline);
    pipeline.prefillChunkSize = PREFILL_CHUNK_SIZE;
    pipeline.embedAndForward = async (data: unknown, tokenCount: number) => {
      const logits = await embedAndForward(data, tokenCount);
      // Generated tokens come one at a time, and don't need the wait.
      if (tokenCount > 1) await pipeline.sync();
      return logits;
    };
  }
}

self.onmessage = (message: MessageEvent) => {
  limitPrefillMemory();
  handler.onmessage(message);
};
