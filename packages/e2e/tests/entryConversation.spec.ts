import { test, expect } from "@playwright/test";
import { parseConversation } from "../../../apps/web/src/services/entryConversation";

const quote = { blockquote: true };

test("splits an entry into its opening, questions and answers", () => {
  const conversation = parseConversation([
    { insert: "I went to the " },
    { insert: "gym", attributes: { bold: true } },
    { insert: " a lot\n\nWhat do you like about it?" },
    { insert: "\n", attributes: quote },
    { insert: "The walk there.\nAnd the quiet.\n\nWhat is quiet about it?" },
    { insert: "\n", attributes: quote },
    { insert: "\n" },
  ]);

  expect(conversation).toEqual({
    opening: "I went to the gym a lot",
    exchanges: [
      {
        question: "What do you like about it?",
        answer: "The walk there.\nAnd the quiet.",
      },
      { question: "What is quiet about it?", answer: "" },
    ],
  });
});

test("keeps a quote that isn't a question as the user's text", () => {
  const conversation = parseConversation([
    { insert: "Read this today:\nThe obstacle is the way." },
    { insert: "\n", attributes: quote },
    { insert: "It stuck with me.\n" },
  ]);

  expect(conversation).toEqual({
    opening: "Read this today:\nThe obstacle is the way.\nIt stuck with me.",
    exchanges: [],
  });
});
