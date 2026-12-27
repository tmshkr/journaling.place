import { useEffect, useRef, useState } from "react";
import { useQuery } from "react-query";
import { SparklesIcon } from "@heroicons/react/24/outline";
import {
  formatForAria,
  formatForDisplay,
  useHotkey,
} from "@tanstack/react-hotkeys";

import {
  askFollowUpQuestion,
  followUpModels,
  getSavedModel,
  saveModel,
} from "src/services/followUpQuestion";
import type { FollowUpModel } from "src/services/followUpQuestion";
import { getUserText } from "src/services/entryConversation";
import type { EntryConversation } from "src/services/entryConversation";
import { mayBeAtRisk } from "src/services/riskCheck";
import { SupportContacts, SupportMessage } from "./SupportInfo";
import {
  isModelDownloaded,
  isModelLoaded,
  loadModel,
  LoadingCancelledError,
  unload,
} from "src/services/webllm";

type Status = "idle" | "confirmDownload" | "loading" | "thinking";

const shortcut = "Mod+Enter"; // Cmd+Return on Apple devices, else Ctrl+Enter

async function isFeatureEnabled(): Promise<boolean> {
  const response = await fetch("/api/info");
  return (await response.json()).followUpQuestions;
}

// Asks a question about the entry being written, using a model that runs in
// the browser. The entry's text isn't sent anywhere. The question goes to
// onQuestion, which adds it to the entry.
export function FollowUpQuestion({
  prompt,
  editorRef,
  getConversation,
  onQuestion,
}) {
  const [status, setStatus] = useState<Status>("idle");
  const [model, setModel] = useState<FollowUpModel>(getSavedModel);
  const [progress, setProgress] = useState(0);
  const [hasAsked, setHasAsked] = useState(false);
  const [message, setMessage] = useState("");
  const [showSupport, setShowSupport] = useState(false);

  const { data: enabled } = useQuery({
    queryKey: "followUpQuestionsEnabled",
    queryFn: isFeatureEnabled,
    staleTime: Infinity,
  });

  // The editor shows another entry once this has unmounted, so a question
  // that finishes later must not be added to it.
  const isMounted = useRef(true);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
      // The model takes about 1GB of GPU memory, so don't keep it around.
      unload();
    };
  }, []);

  const isAvailable = enabled && "gpu" in navigator;

  const ask = async ({ mayDownload }: { mayDownload: boolean }) => {
    setMessage("");
    const conversation: EntryConversation = getConversation();
    const userText = getUserText(conversation);
    if (!userText) {
      setMessage("Write a little first, then ask for a question about it.");
      return;
    }

    // Before anything else, so it works without the model. The model's quotes
    // are left out, because it sometimes brings up suicide for no reason.
    const atRisk = mayBeAtRisk(userText);
    setShowSupport(atRisk);
    if (atRisk) {
      setStatus("idle");
      return;
    }

    try {
      if (!isModelLoaded(model)) {
        setProgress(0);
        setStatus("loading");
        if (!mayDownload && !(await isModelDownloaded(model))) {
          setStatus("confirmDownload");
          return;
        }
        await loadModel(model, (report) => setProgress(report.progress));
      }

      setStatus("thinking");
      let question = "";
      for await (const text of askFollowUpQuestion(conversation, {
        model,
        journalPrompt: prompt?.text,
      })) {
        question += text;
      }
      question = question.trim().replace(/\s+/g, " ");
      if (!isMounted.current) return;
      if (question) {
        onQuestion(question);
        setHasAsked(true);
      }
    } catch (err) {
      if (err instanceof LoadingCancelledError) return;
      console.error("Unable to ask a follow-up question", err);
      // The engine can't be used again after running out of memory.
      await unload();
      setMessage(
        "Something went wrong. Your entry is safe. Reload the page to try again.",
      );
    }
    setStatus("idle");
  };

  const chooseModel = (choice: FollowUpModel) => {
    setModel(choice);
    saveModel(choice);
    setMessage("");
  };

  const cancelDownload = async () => {
    await unload();
    setMessage("");
    setStatus("idle");
  };

  // It never agrees to a download.
  useHotkey(isAvailable ? shortcut : null, () => ask({ mayDownload: false }), {
    target: editorRef,
    enabled: status === "idle",
    // Handled before the editor sees it, and even while a question is on its
    // way, so that it never adds a line break.
    capture: true,
    preventDefault: "always",
  });

  // After the shortcut, the answer may be below the visible part of the page.
  const section = useRef<HTMLElement>(null);
  const needsAttention =
    status === "confirmDownload" || showSupport || message !== "";
  useEffect(() => {
    if (needsAttention) section.current?.scrollIntoView({ block: "nearest" });
  }, [needsAttention]);

  if (!isAvailable) return null;

  return (
    <section
      ref={section}
      data-test="follow-up-question"
      aria-label="Follow-up question"
    >
      {showSupport && <SupportMessage />}

      {status === "confirmDownload" ? (
        <div className="rounded-page bg-paper-shade p-[18px] text-[15px] leading-[23px]">
          <p>
            This uses {model}, an AI model that runs on your device, so your
            entry stays private. It&apos;s a one-time download of about{" "}
            {followUpModels[model].downloadSize}, so Wi-Fi is best.{" "}
            {followUpModels[model].note}
          </p>
          <div className="mt-4 flex flex-wrap gap-2.5">
            <button
              className="btn-primary"
              onClick={() => ask({ mayDownload: true })}
            >
              Download
            </button>
            <button className="btn-secondary" onClick={() => setStatus("idle")}>
              Not now
            </button>
          </div>
        </div>
      ) : status === "loading" ? (
        <div className="text-sm">
          <label>
            Getting the model ready…
            <progress
              className="my-2 block w-full accent-pen"
              value={progress}
              max={1}
            />
          </label>
          <button className="btn-secondary" onClick={cancelDownload}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            className="btn-secondary"
            aria-keyshortcuts={formatForAria(shortcut)}
            disabled={status === "thinking"}
            onClick={() => ask({ mayDownload: false })}
          >
            <SparklesIcon className="w-[18px]" aria-hidden="true" />
            {status === "thinking"
              ? "Reading your entry…"
              : hasAsked
                ? "Ask me another question"
                : "Ask me a follow-up question"}
            <kbd
              aria-hidden="true"
              className="hidden font-sans font-normal text-ink-muted md:inline"
            >
              {formatForDisplay(shortcut)}
            </kbd>
          </button>
          <select
            aria-label="AI model"
            className="h-11 max-w-full border-0 border-b border-ink-muted bg-paper px-2.5 text-sm disabled:opacity-50"
            value={model}
            disabled={status === "thinking"}
            onChange={(e) => chooseModel(e.target.value as FollowUpModel)}
          >
            {Object.entries(followUpModels).map(
              ([name, { summary, downloadSize }]) => (
                <option key={name} value={name}>
                  {name} ({summary}, {downloadSize})
                </option>
              ),
            )}
          </select>
        </div>
      )}

      <p
        role="status"
        className="text-sm text-ink-muted [&:not(:empty)]:mt-2.5"
      >
        {message}
      </p>

      {!showSupport && (
        <details className="mt-2.5 text-sm text-ink-muted">
          <summary className="cursor-pointer leading-8">
            Need to talk to someone?
          </summary>
          <div className="mt-1 leading-[22px]">
            <SupportContacts />
          </div>
        </details>
      )}
    </section>
  );
}
