import { router } from "../index.ts";
import { getJournals } from "./getJournals.ts";
import { getTestJournals } from "./getTestJournals.ts";
import { createJournal } from "./createJournal.ts";
import { updateJournal } from "./updateJournal.ts";
import { updateJournalStatus } from "./updateJournalStatus.ts";

export const journalRouter = router({
  getJournals,
  getTestJournals,
  createJournal,
  updateJournal,
  updateJournalStatus,
});
