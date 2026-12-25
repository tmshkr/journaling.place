// Throwaway spike page for measuring WebLLM. It returns a 404 unless the
// server runs with USE_WEBLLM=1, and always in production builds.
import { env } from "@repo/env";
import { useEffect, useState } from "react";
import type { GetServerSideProps } from "next";
import {
  deleteCachedModels,
  generate,
  isModelLoaded,
  loadModel,
  models,
  unload,
} from "src/services/webllm";
import type { ModelName } from "src/services/webllm";
import { askFollowUpQuestion } from "src/services/followUpQuestion";

export const getServerSideProps: GetServerSideProps = async () =>
  env.USE_WEBLLM && env.NODE_ENV !== "production"
    ? { props: {} }
    : { notFound: true };

const LOG_KEY = "webllm-spike-log";
const STEP_KEY = "webllm-spike-step";

const buttonStyle = "btn-primary";
const fieldStyle = "rounded-md border border-ink-muted bg-paper p-2";

const seconds = (ms: number) => `${(ms / 1000).toFixed(2)}s`;

function getHeapSize() {
  const heap = (performance as any).memory?.usedJSHeapSize;
  return heap ? `${Math.round(heap / 1e6)}MB` : "not reported";
}

export default function WebLLMSpike() {
  const [modelName, setModelName] = useState<ModelName>("SmolLM2 360M");
  const [loadedModel, setLoadedModel] = useState("");
  const [prompt, setPrompt] = useState(
    "Write one thoughtful journaling question for someone who had a busy week and wants to slow down.",
  );
  const [asksFollowUp, setAsksFollowUp] = useState(false);
  const [step, setStep] = useState("");
  const [progress, setProgress] = useState("");
  const [output, setOutput] = useState("");
  const [log, setLog] = useState<string[]>([]);

  const addToLog = (entry: string) =>
    setLog((entries) => {
      const updated = [...entries, entry];
      localStorage.setItem(LOG_KEY, JSON.stringify(updated));
      return updated;
    });

  useEffect(() => {
    const saved: string[] = JSON.parse(localStorage.getItem(LOG_KEY) || "[]");
    // A step that is still recorded never finished: the tab was killed.
    const unfinishedStep = localStorage.getItem(STEP_KEY);
    if (unfinishedStep) {
      saved.push(`TAB DIED OR RELOADED during: ${unfinishedStep}`);
      localStorage.removeItem(STEP_KEY);
      localStorage.setItem(LOG_KEY, JSON.stringify(saved));
    }
    setLog(saved);
    return () => {
      unload();
    };
  }, []);

  const runStep = async (name: string, action: () => Promise<void>) => {
    setStep(name);
    localStorage.setItem(STEP_KEY, name);
    try {
      await action();
    } catch (err: any) {
      addToLog(`FAILED ${name}: ${err?.message || err}`);
    } finally {
      localStorage.removeItem(STEP_KEY);
      setStep("");
      setProgress("");
    }
  };

  const handleLoad = () =>
    runStep(`load ${modelName}`, async () => {
      setLoadedModel("");
      let downloadedMB = 0;
      const start = performance.now();
      const { modelId, wasCached } = await loadModel(modelName, ({ text }) => {
        setProgress(text);
        const fetched = text.match(/(\d+)MB fetched/);
        if (fetched) downloadedMB = Number(fetched[1]);
      });
      const duration = performance.now() - start;
      setLoadedModel(modelId);
      addToLog(
        `LOAD ${modelId}: ${wasCached ? "cached" : "cold"}, ${seconds(
          duration,
        )}, download ${wasCached ? 0 : downloadedMB}MB`,
      );
    });

  const handleGenerate = () =>
    runStep(`generate with ${loadedModel}`, async () => {
      setOutput("");
      const start = performance.now();
      let firstTokenAt = 0;
      const stream = asksFollowUp
        ? askFollowUpQuestion(
            { opening: prompt, exchanges: [] },
            {
              // SmolLM2 has no instructions of its own.
              model: isModelLoaded("Llama 3.2 3B")
                ? "Llama 3.2 3B"
                : "Llama 3.2 1B",
            },
          )
        : generate([{ role: "user", content: prompt }]);
      let next = await stream.next();
      while (!next.done) {
        firstTokenAt ||= performance.now();
        const text = next.value;
        setOutput((current) => current + text);
        next = await stream.next();
      }
      const usage = next.value;
      addToLog(
        `GENERATE ${loadedModel}: ${
          usage?.prompt_tokens
        } input tokens, first token ${seconds(
          firstTokenAt - start,
        )}, ${usage?.extra.decode_tokens_per_s.toFixed(1)} tok/s, ${
          usage?.completion_tokens
        } tokens, total ${seconds(
          performance.now() - start,
        )}, page JS heap ${getHeapSize()}`,
      );
    });

  const handleUnload = () =>
    runStep("unload", async () => {
      await unload();
      setLoadedModel("");
    });

  const handleDeleteCache = () =>
    runStep("delete cached models", async () => {
      await deleteCachedModels();
      setLoadedModel("");
      addToLog("CACHE cleared");
    });

  const handleClearLog = () => {
    localStorage.removeItem(LOG_KEY);
    setLog([]);
  };

  const busy = step !== "";

  return (
    <main className="mx-auto max-w-2xl space-y-4 p-4">
      <h1 className="text-2xl font-bold">WebLLM spike</h1>

      <div className="flex flex-wrap gap-2">
        <select
          aria-label="Model"
          className={fieldStyle}
          value={modelName}
          disabled={busy}
          onChange={(e) => setModelName(e.target.value as ModelName)}
        >
          {Object.keys(models).map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
        <button className={buttonStyle} disabled={busy} onClick={handleLoad}>
          Load
        </button>
        <button
          className={buttonStyle}
          disabled={busy || !loadedModel}
          onClick={handleUnload}
        >
          Unload
        </button>
        <button
          className={buttonStyle}
          disabled={busy}
          onClick={handleDeleteCache}
        >
          Delete downloads
        </button>
      </div>

      <p className="break-words text-sm" role="status">
        {step ? `${step}… ${progress}` : loadedModel || "No model loaded"}
      </p>

      <textarea
        aria-label="Prompt"
        className={`${fieldStyle} w-full`}
        rows={4}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
      />
      <label className="block text-sm">
        <input
          type="checkbox"
          className="mr-2 rounded"
          checked={asksFollowUp}
          onChange={(e) => setAsksFollowUp(e.target.checked)}
        />
        Treat this as a journal entry and ask a follow-up question
      </label>
      <button
        className={buttonStyle}
        disabled={busy || !loadedModel || !prompt.trim()}
        onClick={handleGenerate}
      >
        Generate
      </button>
      <p data-testid="output" className="whitespace-pre-wrap">
        {output}
      </p>

      <h2 className="text-lg font-bold">Results</h2>
      <pre data-testid="log" className="whitespace-pre-wrap text-xs">
        {log.join("\n")}
      </pre>
      <div className="flex gap-2">
        <button
          className={buttonStyle}
          disabled={!log.length}
          onClick={() =>
            navigator.clipboard.writeText(
              [navigator.userAgent, ...log].join("\n"),
            )
          }
        >
          Copy results
        </button>
        <button
          className={buttonStyle}
          disabled={!log.length}
          onClick={handleClearLog}
        >
          Clear results
        </button>
      </div>
    </main>
  );
}
