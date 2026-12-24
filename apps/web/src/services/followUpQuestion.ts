import {
  buildCompanionMessages,
  buildShortMessages,
} from "src/services/followUpPrompt";
import type {
  EntryConversation,
  Exchange,
} from "src/services/entryConversation";
import { countTokens, generate, keepLastTokens } from "src/services/webllm";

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
const MIN_OPENING_TOKENS = 500;
const MAX_REPLY_TOKENS = 200;

interface FollowUpOptions {
  model: FollowUpModel;
  journalPrompt?: string;
}

// Yields the question as it's generated. The model must be loaded, and the
// entry checked with mayBeAtRisk().
export async function* askFollowUpQuestion(
  conversation: EntryConversation,
  { model, journalPrompt }: FollowUpOptions,
) {
  const messages = followUpModels[model].buildMessages({
    ...(await shorten(conversation)),
    journalPrompt,
  });

  return yield* generate(messages, MAX_REPLY_TOKENS);
}

// Drops the oldest exchanges of a long entry, and cuts long text to its end,
// so that what the user wrote last is always kept.
async function shorten({
  opening,
  exchanges,
}: EntryConversation): Promise<EntryConversation> {
  let tokensLeft = MAX_ENTRY_TOKENS;
  const kept: Exchange[] = [];

  for (const { question, answer } of [...exchanges].reverse()) {
    const spare =
      tokensLeft - MIN_OPENING_TOKENS - (await countTokens(question));
    if (spare <= 0) break;
    const shortAnswer = await keepLastTokens(answer, spare);
    kept.unshift({ question, answer: shortAnswer });
    tokensLeft = spare + MIN_OPENING_TOKENS - (await countTokens(shortAnswer));
  }

  return {
    opening: await keepLastTokens(opening, tokensLeft),
    exchanges: kept,
  };
}
