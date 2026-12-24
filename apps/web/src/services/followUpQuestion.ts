import {
  buildCompanionMessages,
  buildShortMessages,
} from "src/services/followUpPrompt";
import { generate, keepLastTokens } from "src/services/webllm";

// The models the user can choose from. The keys are names in webllm.ts, and
// are shown to the user.
export const followUpModels = {
  "Llama 3.2 1B": {
    summary: "faster",
    downloadSize: "660 MB",
    note: "It can make mistakes.",
    buildMessages: buildShortMessages,
  },
  "Llama 3.2 3B": {
    summary: "better questions",
    downloadSize: "1.7 GB",
    note: "It needs about 2.5 GB of free memory, so it may not work on a phone. It can make mistakes.",
    buildMessages: buildCompanionMessages,
  },
};

export type FollowUpModel = keyof typeof followUpModels;

const DEFAULT_MODEL: FollowUpModel = "Llama 3.2 1B";
const MODEL_KEY = "followUpModel";

// The choice stays on this device, because the download does too.
export function getSavedModel(): FollowUpModel {
  const saved = localStorage.getItem(MODEL_KEY);
  return saved && saved in followUpModels
    ? (saved as FollowUpModel)
    : DEFAULT_MODEL;
}

export function saveModel(model: FollowUpModel) {
  localStorage.setItem(MODEL_KEY, model);
}

// The models read at most 4096 tokens, reply included. These leave room for
// the instructions and the journaling prompt.
const MAX_ENTRY_TOKENS = 2500;
const MAX_REPLY_TOKENS = 200;
const MAX_PREVIOUS_QUESTIONS = 5;

interface FollowUpOptions {
  model: FollowUpModel;
  journalPrompt?: string;
  previousQuestions: string[];
}

// Yields the question as it's generated. A long entry is cut to its end,
// which is the part the user wrote last. The model must be loaded, and the
// entry checked with mayBeAtRisk().
export async function* askFollowUpQuestion(
  entryText: string,
  { model, journalPrompt, previousQuestions }: FollowUpOptions,
) {
  const messages = followUpModels[model].buildMessages({
    entryText: await keepLastTokens(entryText.trim(), MAX_ENTRY_TOKENS),
    journalPrompt,
    previousQuestions: previousQuestions.slice(-MAX_PREVIOUS_QUESTIONS),
  });

  return yield* generate(messages, MAX_REPLY_TOKENS);
}
