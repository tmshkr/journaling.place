// Splits an entry into what the user first wrote and the model's follow-up
// questions, each with the answer below it.

// The Quill formats of a line written by the model. The author is saved with
// the entry, and tells the model's quotes apart from the user's own.
export const modelQuote = { blockquote: true, author: "model" };

export interface Exchange {
  /** The model's whole reply, which may not be a question. */
  question: string;
  /** Empty if the user hasn't answered. */
  answer: string;
}

export interface EntryConversation {
  opening: string;
  exchanges: Exchange[];
}

interface DeltaOp {
  insert?: unknown;
  attributes?: Record<string, unknown>;
}

export function parseConversation(ops: DeltaOp[]): EntryConversation {
  let opening = "";
  const exchanges: Exchange[] = [];

  for (const { text, isByModel } of getLines(ops)) {
    const current = exchanges[exchanges.length - 1];
    if (isByModel) {
      if (text.trim()) exchanges.push({ question: text.trim(), answer: "" });
    } else if (current) {
      current.answer += text + "\n";
    } else {
      opening += text + "\n";
    }
  }

  return {
    opening: opening.trim(),
    exchanges: exchanges.map(({ question, answer }) => ({
      question,
      answer: answer.trim(),
    })),
  };
}

// Only what the user wrote, without the model's quotes.
export function getUserText({ opening, exchanges }: EntryConversation) {
  return [opening, ...exchanges.map(({ answer }) => answer)].join("\n").trim();
}

// In a Quill delta, a line's formats are on the line break that ends it.
function getLines(ops: DeltaOp[]) {
  const lines: { text: string; isByModel: boolean }[] = [];
  let text = "";
  for (const { insert, attributes } of ops) {
    if (typeof insert !== "string") continue;
    const parts = insert.split("\n");
    parts.forEach((part, i) => {
      text += part;
      if (i === parts.length - 1) return;
      const isByModel =
        Boolean(attributes?.blockquote) &&
        attributes?.author === modelQuote.author;
      lines.push({ text, isByModel });
      text = "";
    });
  }
  if (text) lines.push({ text, isByModel: false });
  return lines;
}
