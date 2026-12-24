import { test, expect } from "@playwright/test";
import {
  getUserText,
  modelQuote,
  parseConversation,
} from "../../../apps/web/src/services/entryConversation";
import { mayBeAtRisk } from "../../../apps/web/src/services/riskCheck";

const ownQuote = { blockquote: true };

test("splits an entry into its opening, questions and answers", () => {
  const conversation = parseConversation([
    { insert: "I went to the " },
    { insert: "gym", attributes: { bold: true } },
    { insert: " a lot\n\nWhat do you like about it?" },
    { insert: "\n", attributes: modelQuote },
    { insert: "The walk there.\nAnd the quiet.\n\nWhat is quiet about it?" },
    { insert: "\n", attributes: modelQuote },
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

test("recognizes a reply that isn't a question", () => {
  const conversation = parseConversation([
    { insert: "Tired.\nI don't see an entry." },
    { insert: "\n", attributes: modelQuote },
    { insert: "It's up there.\n" },
  ]);

  expect(conversation).toEqual({
    opening: "Tired.",
    exchanges: [
      { question: "I don't see an entry.", answer: "It's up there." },
    ],
  });
});

test("keeps the user's own quotes as their text", () => {
  const conversation = parseConversation([
    { insert: "Read this today:\nWho watches the watchmen?" },
    { insert: "\n", attributes: ownQuote },
    { insert: "It stuck with me.\n" },
  ]);

  expect(conversation).toEqual({
    opening: "Read this today:\nWho watches the watchmen?\nIt stuck with me.",
    exchanges: [],
  });
});

test("checks only the user's words for signs of danger", () => {
  const entryWithAnswer = (answer: string) =>
    getUserText(
      parseConversation([
        { insert: "Hello.\nI can't go on, as your entry discusses suicide." },
        { insert: "\n", attributes: modelQuote },
        { insert: `${answer}\n` },
      ]),
    );

  expect(entryWithAnswer("It does not.")).toBe("Hello.\nIt does not.");
  expect(mayBeAtRisk(entryWithAnswer("It does not."))).toBe(false);
  expect(mayBeAtRisk(entryWithAnswer("I want to die."))).toBe(true);
});
