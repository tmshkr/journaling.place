import { useEffect } from "react";
import { useRouter } from "next/router";
import Link from "next/link";
import { ChevronUpDownIcon } from "@heroicons/react/24/outline";

import { setLoading } from "src/store/loading";

// A picture of the editor, for visitors who aren't signed in. It's plain HTML,
// so they don't have to download Quill. It should look like the real one,
// which entry.scss styles.
export function DemoEditor({ dispatch }) {
  const { asPath } = useRouter();

  useEffect(() => {
    dispatch(setLoading({ editor: false }));
  }, [dispatch]);

  return (
    <>
      <div className="column flex text-ink-muted" aria-hidden="true">
        <span className="flex h-11 w-[102px] items-center justify-between text-[15px]">
          Normal
          <ChevronUpDownIcon className="w-[18px]" />
        </span>
        {toolbarIcons.map(({ name, path }) => (
          <svg
            key={name}
            className="h-11 w-11 p-[13px]"
            viewBox="0 0 18 18"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d={path} />
          </svg>
        ))}
      </div>
      <div className="column flex-1 space-y-8 pt-2 font-write text-[17px] leading-8 md:text-lg md:leading-8">
        <p>Want to start journaling but don&apos;t know where to start?</p>
        <p>You&apos;re in the right place.</p>
        <p>
          Journaling is a healthy habit, but a blank page can be intimidating.
        </p>
        <p>What do you even write about?</p>
        <p>That&apos;s why journaling.place exists.</p>
        <p>
          Get some help on your journaling journey with a growing library of
          thoughtful and inspiring prompts, or write freestyle with no prompt.
        </p>
        <p>
          It all gets encrypted on your device, and only <strong>you</strong>{" "}
          hold the key, so nobody else can read your journal.
        </p>
        <p>Sign in now to get started!</p>
      </div>
      <div className="column flex flex-col items-center gap-3 pb-8 pt-10 text-center">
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

const toolbarIcons = [
  {
    name: "bold",
    path: "M5 4h4.5a2.5 2.5 0 0 1 0 5H5zM5 9h5.5a2.5 2.5 0 0 1 0 5H5z",
  },
  { name: "italic", path: "M7 4h6M5 14h6M10 4 8 14" },
  { name: "underline", path: "M5 3v6a4 4 0 0 0 8 0V3M3.5 15.5h11" },
  { name: "code block", path: "M5 7 3 9l2 2M13 7l2 2-2 2M10 5 8 13" },
];
