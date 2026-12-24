import { JournalGrid } from "src/components/JournalGrid";
import { useJournals } from "src/components/JournalGrid/useJournals";

export default function JournalIndex() {
  const journals = useJournals("ACTIVE");
  if (!journals) return null;

  return (
    <JournalGrid
      caption="Journal entries"
      emptyMessage="You don't have any entries yet."
      journals={journals}
    />
  );
}

JournalIndex.auth = true;
