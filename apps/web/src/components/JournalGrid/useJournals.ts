import { useMemo } from "react";
import { useQuery } from "react-query";
import type { JournalStatus } from "common/prisma/generated/client";

import type { JournalCache } from "src/services/journal";

// Returns the entries with this status, or null until this device has had them
// all once.
export function useJournals(status: JournalStatus) {
  const { data } = useQuery<JournalCache>({
    queryKey: "journal",
  });

  return useMemo(() => {
    if (!data?.loaded) return null;
    return Object.values(data.journalsById).filter((j) => j.status === status);
  }, [data, status]);
}
