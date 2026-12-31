import { useEffect, useRef } from "react";
import Quill from "src/lib/quill";
import { readOnlyContents } from "src/services/readOnlyContents";

/** An entry's text as the editor shows it, to be read only. */
export function ReadOnlyEntry({ text }: { text: string }) {
  const container = useRef<HTMLDivElement>(null);
  const { isEmpty } = readOnlyContents(text);

  useEffect(() => {
    const parent = container.current;
    if (!parent) return;
    const root = document.createElement("div");
    parent.replaceChildren(root);
    const quill = new Quill(root, {
      readOnly: true,
      theme: "snow",
      modules: { toolbar: false },
    });
    quill.setContents(readOnlyContents(text).ops as any);
    return () => parent.replaceChildren();
  }, [text]);

  if (isEmpty) return <p className="text-sm text-ink-muted">No text</p>;
  return <div ref={container} className="entry entry-in-dialog" />;
}
