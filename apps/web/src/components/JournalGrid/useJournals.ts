import { useMemo } from "react";
import { useQuery } from "react-query";
import type { JournalStatus } from "@prisma/client";

import type { JournalCache } from "src/services/journal";

// Returns the synced entries with this status, or null before the first sync.
export function useJournals(status: JournalStatus) {
  const { data, dataUpdatedAt } = useQuery<JournalCache>({
    queryKey: "journal",
  });

  // A sync changes the cache in place, so `data` can be the same object with
  // new entries in it. `dataUpdatedAt` changes with every sync.
  return useMemo(() => {
    if (!data?.ts) return null;
    return Object.values(data.journalsById).filter((j) => j.status === status);
  }, [data, dataUpdatedAt, status]);
}
