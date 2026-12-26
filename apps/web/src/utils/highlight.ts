export interface HighlightPart {
  text: string;
  isMatch: boolean;
}

/** Splits text into the parts that match the search, in any case, and the rest. */
export function highlight(text: string, search: string): HighlightPart[] {
  if (!search) return [{ text, isMatch: false }];
  const literal = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text
    .split(new RegExp(`(${literal})`, "gi"))
    .map((part, index) => ({ text: part, isMatch: index % 2 === 1 }))
    .filter((part) => part.text !== "");
}
