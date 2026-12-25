import { useEffect, useRef } from "react";
import Quill from "quill";
import "quill/dist/quill.core.css";
import "quill/dist/quill.snow.css";

import { setLoading } from "src/store/loading";

import { useRouter } from "next/router";
import Link from "next/link";

export default function DemoEditor({ dispatch, loading }) {
  const quillRef: any = useRef(null);
  const { asPath } = useRouter();

  useEffect(() => {
    if (!quillRef.current) {
      quillRef.current = new Quill("#editor", {
        modules: {
          toolbar: [
            [{ header: [1, 2, false] }],
            ["bold", "italic", "underline"],
            ["code-block"],
          ],
        },
        placeholder: "Compose an epic...",
        theme: "snow", // or 'bubble'
      });
      quillRef.current.disable();

      dispatch(setLoading({ ...loading, editor: false }));
      typeString(quillRef);
    }
  }, []);

  return (
    <>
      <div className="entry">
        <div id="editor" className="min-h-[60vh]" />
      </div>
      <div className="column flex flex-col items-start gap-3 pb-8 pt-6">
        <Link
          className="btn-primary"
          data-test="sign-in-button"
          href={{ pathname: "/signin", query: { callbackURL: asPath } }}
        >
          Sign In
        </Link>
        <p className="text-[15px] leading-6">
          Sign in to save your journal to the cloud <br />
          with end-to-end encryption.
        </p>
      </div>
    </>
  );
}

async function typeString(quillRef) {
  let str = "";
  for (let i = 0; i < copy.length; i++) {
    str += copy[i];
    quillRef.current.setText(str);
    quillRef.current.formatText(407, 409, "bold", true);
    quillRef.current.formatText(410, copy.length, "bold", false);
    await new Promise((resolve) => setTimeout(resolve, 42));
  }
}

const copy = `Want to start journaling but don't know where to start?

You're in the right place.

Journaling is a healthy habit, but a blank page can be intimidating.

What do you even write about?

That's why journaling.place exists.

Get some help on your journaling journey with a growing library of thoughtful and inspiring prompts, or write freestyle with no prompt.

It all gets encrypted on your device, and only you hold the key, so nobody else can read your journal.

Sign in now to get started!`;
