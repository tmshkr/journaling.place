interface Op {
  insert?: unknown;
  attributes?: Record<string, unknown>;
}

const isPicture = (insert: unknown) =>
  typeof insert === "object" && insert !== null && "image" in insert;

function parseOps(text: string): Op[] {
  try {
    const delta = JSON.parse(text);
    const ops = Array.isArray(delta) ? delta : delta.ops;
    if (Array.isArray(ops)) return ops;
  } catch {
    // Entries from before Quill are plain text.
  }
  return [{ insert: text }];
}

/**
 * What to show of an entry's text that is only to be read. Anything embedded
 * other than a picture is left out: a video is a frame with another page in it.
 *
 * @param text A Quill Delta as JSON, or plain text.
 */
export function readOnlyContents(text: string) {
  const ops = parseOps(text).map((op) =>
    typeof op.insert === "string" || isPicture(op.insert)
      ? op
      : { insert: "[…]" }
  );
  const isEmpty = ops.every(
    ({ insert }) => typeof insert === "string" && !insert.trim()
  );
  return { ops, isEmpty };
}
