import dynamic from "next/dynamic";
import { useRouter } from "next/router";
import { clsx } from "clsx";

import { useAppDispatch, useAppSelector } from "src/store";
import { selectLoadingState } from "src/store/loading";
import { useSession } from "src/services/authClient";
import { selectModal } from "src/store/modal";

const QuillEditor = dynamic(() => import("src/components/QuillEditor"), {
  ssr: false,
});
const DemoEditor = dynamic(() => import("src/components/landing/DemoEditor"), {
  ssr: false,
});

export function JournalView({ prompt, journal }) {
  const dispatch = useAppDispatch();
  const router = useRouter();
  const { user } = useSession();
  const loading = useAppSelector(selectLoadingState);
  const modal = useAppSelector(selectModal);

  const page = (
    <div className="flex flex-1 flex-col">
      <div
        className="ribbon absolute right-[26px] top-0 z-[11] h-[84px] md:right-[92px] md:h-32"
        aria-hidden="true"
      />
      {/* Everything stays clear of the ribbon, which has no room beside it on
          a phone unless a prompt pushes the toolbar down. */}
      <div
        className={clsx(
          "column md:pt-[34px]",
          prompt?.text ? "pt-[26px]" : "pt-[84px]",
        )}
      >
        {prompt?.text && (
          <h2 className="mb-1.5 pr-[34px] font-print text-[27px] leading-[30px] [text-wrap:balance] md:mb-3.5 md:pr-[100px] md:text-4xl xl:pr-0">
            {prompt.text}
          </h2>
        )}
      </div>
      {user ? (
        <QuillEditor
          {...{ user, prompt, router, loading, dispatch, journal, modal }}
        />
      ) : (
        <DemoEditor {...{ loading, dispatch }} />
      )}
    </div>
  );

  if (user) return page; // inside AppShell

  return (
    <div className="cover min-h-screen pl-6 pr-1.5 md:py-3 md:pr-3.5">
      <main className="page flex min-h-screen flex-col md:min-h-[calc(100vh-24px)]">
        {page}
      </main>
    </div>
  );
}
