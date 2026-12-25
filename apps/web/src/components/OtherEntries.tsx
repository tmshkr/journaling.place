import Link from "next/link";
import { useQueryClient } from "react-query";
import { JournalCache, CachedJournal } from "src/services/journal";

import { UndecryptableLabel } from "./UndecryptableLabel";
import dayjs from "src/lib/dayjs";

export function OtherEntries({ prompt, journal }) {
  const queryClient = useQueryClient();
  const cache = queryClient.getQueryData<JournalCache>("journal");
  if (!journal && !prompt) return null;
  if (!cache) return null;

  const { journalsById, journalsByPromptId } = cache;
  const relatedJournals: CachedJournal[] = [];

  if (journalsByPromptId[prompt?.id]) {
    for (const journalId of journalsByPromptId[prompt.id]) {
      if (journalId !== journal?.id) {
        relatedJournals.push(journalsById[journalId]);
      }
    }
  }

  if (relatedJournals.length === 0) return null;

  return (
    <div className="my-10">
      <h3 className="mb-2 font-print text-[28px] leading-8">More Responses</h3>
      <ul role="list" className="divide-y border-y">
        {relatedJournals
          .sort((a, b) => {
            return (
              new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
            );
          })
          .map((journal) => {
            return journal.status === "ACTIVE" ? (
              <li key={journal.id}>
                <Link
                  href={`/journal/${journal.id}`}
                  className="flex h-[68px] items-center justify-between gap-4 hover:bg-paper-shade"
                >
                  <div className="min-w-0">
                    {journal.decryptionFailed ? (
                      <UndecryptableLabel />
                    ) : (
                      <p className="truncate font-write text-base">
                        {journal.plaintext}
                      </p>
                    )}
                  </div>
                  <p className="flex-none text-[13px] tabular-nums text-ink-muted sm:text-sm">
                    {dayjs(journal.updatedAt).format("MMM D h:mm A")}
                  </p>
                </Link>
              </li>
            ) : null;
          })}
      </ul>
    </div>
  );
}
