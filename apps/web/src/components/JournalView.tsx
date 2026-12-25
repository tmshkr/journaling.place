import dynamic from "next/dynamic";
import { useRouter } from "next/router";

import { useAppDispatch, useAppSelector } from "src/store";
import { selectLoadingState } from "src/store/loading";
import { useSession } from "src/services/authClient";
import { selectModal } from "src/store/modal";
import { DemoEditor } from "src/components/landing/DemoEditor";

const QuillEditor = dynamic(() => import("src/components/QuillEditor"), {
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
      <div className="column pt-[26px] md:pt-[34px]">
        {prompt?.text && (
          <h2 className="mb-1.5 font-print text-[27px] leading-[30px] [text-wrap:balance] md:mb-3.5 md:text-4xl">
            {prompt.text}
          </h2>
        )}
      </div>
      {user ? (
        <QuillEditor
          {...{ user, prompt, router, loading, dispatch, journal, modal }}
        />
      ) : (
        <DemoEditor dispatch={dispatch} />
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
