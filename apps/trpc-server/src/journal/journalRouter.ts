import { router } from "..";
import { getJournals } from "./getJournals";
import { getTestJournals } from "./getTestJournals";
import { createJournal } from "./createJournal";
import { updateJournal } from "./updateJournal";
import { updateJournalStatus } from "./updateJournalStatus";

export const journalRouter = router({
  getJournals,
  getTestJournals,
  createJournal,
  updateJournal,
  updateJournalStatus,
});
