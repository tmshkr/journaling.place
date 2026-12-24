// Splits an entry into what the user first wrote and the follow-up questions
// they were asked, each with the answer below it.

export interface Exchange {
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

// Follow-up questions are blockquotes. Other quotes are the user's own text,
// so only those that end in a question mark count.
export function parseConversation(ops: DeltaOp[]): EntryConversation {
  let opening = "";
  const exchanges: Exchange[] = [];

  for (const { text, isQuote } of getLines(ops)) {
    const current = exchanges[exchanges.length - 1];
    if (isQuote && /[?？]["”»]?$/.test(text.trim())) {
      exchanges.push({ question: text.trim(), answer: "" });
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

// In a Quill delta, a line's formats are on the line break that ends it.
function getLines(ops: DeltaOp[]) {
  const lines: { text: string; isQuote: boolean }[] = [];
  let text = "";
  for (const { insert, attributes } of ops) {
    if (typeof insert !== "string") continue;
    const parts = insert.split("\n");
    parts.forEach((part, i) => {
      text += part;
      if (i === parts.length - 1) return;
      lines.push({ text, isQuote: Boolean(attributes?.blockquote) });
      text = "";
    });
  }
  if (text) lines.push({ text, isQuote: false });
  return lines;
}
