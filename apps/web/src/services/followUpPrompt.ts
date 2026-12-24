import type { ChatCompletionMessageParam } from "@mlc-ai/web-llm";
import dayjs from "src/lib/dayjs";
import type {
  EntryConversation,
  Exchange,
} from "src/services/entryConversation";
import { buildSystemPrompt } from "src/services/systemPrompt";

// Each model gets the instructions that gave the best questions when tested.
// Neither handles entries about self-harm or danger well enough, so check the
// entry with mayBeAtRisk() before using these.

const differentQuestion =
  "Ask a different question, about another detail in my entry.";

const respondToAnswer =
  "Ask me one short, open question about this latest answer, not one I could answer with yes or no. Build on what I just said, and don't go back to something we already covered. If I corrected you, accept it. Reply with only the question.";

// Llama 3.2 1B follows a few short rules better than many.
const shortSystemPrompt = `You help people reflect on their journal entries. Read the entry and ask one short, open question about it.
- Pick one specific detail, person or feeling from the entry and ask about that. Use the writer's own words.
- Do not ask about something the entry already answers.
- Do not give advice, opinions or summaries.
- Write in the same language as the entry.
Reply with only the question.`;

export interface FollowUpContext extends EntryConversation {
  journalPrompt?: string;
}

export function buildShortMessages({
  opening,
  exchanges,
  journalPrompt,
}: FollowUpContext): ChatCompletionMessageParam[] {
  const promptText = journalPrompt
    ? `Journaling prompt: ${journalPrompt}\n\n`
    : "";

  return [
    { role: "system", content: shortSystemPrompt },
    {
      role: "user",
      content: `${promptText}My journal entry:
"""
${opening}
"""

Ask me one question about my entry.`,
    },
    ...exchangesToMessages(exchanges),
  ];
}

// Llama 3.2 3B can follow the full instructions for a journaling companion.
export function buildCompanionMessages({
  opening,
  exchanges,
  journalPrompt,
}: FollowUpContext): ChatCompletionMessageParam[] {
  return [
    {
      role: "system",
      content: buildSystemPrompt({
        today: dayjs().format("dddd, MMMM D, YYYY"),
        journalPrompt,
        entryText: opening,
      }),
    },
    {
      role: "user",
      content:
        "Read my journal entry and ask me one short follow-up question that helps me go deeper. Ask it in the language my entry is written in. Reply with only the question, unless my entry says that I or someone else may be in danger: then follow your safety rules instead.",
    },
    ...exchangesToMessages(exchanges),
  ];
}

// The model sees a conversation: each question it asked, then the answer.
function exchangesToMessages(
  exchanges: Exchange[],
): ChatCompletionMessageParam[] {
  return exchanges.flatMap(
    ({ question, answer }, i): ChatCompletionMessageParam[] => {
      const isLatest = i === exchanges.length - 1;
      const reply =
        answer && isLatest ? `${answer}\n\n(${respondToAnswer})` : answer;
      return [
        { role: "assistant", content: question },
        { role: "user", content: reply || differentQuestion },
      ];
    },
  );
}
