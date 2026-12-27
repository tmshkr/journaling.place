import { JournalGrid } from "src/components/JournalGrid";
import { trashColumns } from "src/components/JournalGrid/columns";
import { useJournals } from "src/components/JournalGrid/useJournals";

export default function Trash() {
  const journals = useJournals("TRASHED");
  if (!journals) return null;

  return (
    <JournalGrid
      caption="Entries in the trash"
      emptyMessage="The trash is empty."
      journals={journals}
      columns={trashColumns}
    />
  );
}

Trash.auth = true;
