interface Op {
  insert?: unknown;
  attributes?: Record<string, unknown>;
}

/**
 * What may be shown of something inserted. Quill goes by the first name in an
 * object, so only the picture is passed on, and not the object itself.
 */
function shownInsert(insert: unknown) {
  if (typeof insert === "string") return insert;
  const image = (insert as { image?: unknown } | null | undefined)?.image;
  // Also one from another site, as in the editor: the user has to see what
  // they choose between.
  return typeof image === "string" ? { image } : "[…]";
}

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
  const ops = parseOps(text).map((op) => ({
    ...op,
    insert: shownInsert(op?.insert),
  }));
  const isEmpty = ops.every(
    ({ insert }) => typeof insert === "string" && !insert.trim()
  );
  return { ops, isEmpty };
}
