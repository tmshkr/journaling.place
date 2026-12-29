import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import type { PasswordChange } from "src/services/keyring";
import type { AppState } from "./index";

/** What a password change made in this tab is doing. */
export type ChangeStep =
  | "checking"
  | "syncing"
  | "encrypting"
  | "sending"
  // It was sent, and the connection was lost before the reply.
  | "unanswered"
  // The server has said that it's done, and the new key is being looked for.
  | "confirmed";

interface RunningChange {
  userId: string;
  /** The new salt. */
  salt: string;
  step: ChangeStep;
}

interface PasswordChangeState {
  /** The changes stored on this device, which every tab has. */
  changes: PasswordChange[];
  running: RunningChange | null;
}

const initialState: PasswordChangeState = { changes: [], running: null };

const passwordChangeSlice = createSlice({
  name: "passwordChange",
  initialState,
  reducers: {
    setChanges(state, action: PayloadAction<PasswordChange[]>) {
      state.changes = action.payload;
    },
    setRunning(state, action: PayloadAction<RunningChange>) {
      state.running = action.payload;
    },
    noteLostConnection(state) {
      if (state.running?.step === "sending") state.running.step = "unanswered";
    },
    endRunning(state, { payload: salt }: PayloadAction<string>) {
      if (state.running?.salt === salt) state.running = null;
    },
  },
});

export const { endRunning, noteLostConnection, setChanges, setRunning } =
  passwordChangeSlice.actions;

export const selectPasswordChange = (state: AppState) => state.passwordChange;

export interface PasswordNotice {
  status: "unknown" | "unchanged" | "changed";
  changes: PasswordChange[];
}

/**
 * The salts that the server has certainly replaced, whatever the session here
 * says. It can't carry out any other change from them.
 */
export const replacedSalts = (changes: PasswordChange[]) =>
  new Set(
    changes.filter((change) => change.isConfirmed).map(({ from }) => from)
  );

interface NoticeOptions extends PasswordChangeState {
  userId: string;
  /** From the same session as the user's id, or it could be someone else's. */
  serverSalt: string | null;
}

/**
 * What to tell the user about their password. It follows from the salt that the
 * server has now, so that no tab goes on saying what is no longer true. Until
 * the session has been reloaded, it follows from what the server confirmed.
 */
export function passwordNotices({
  changes,
  running,
  userId,
  serverSalt,
}: NoticeOptions): PasswordNotice[] {
  const isRunning = running?.userId === userId && running.step !== "confirmed";
  const replaced = replacedSalts(changes);
  const statusOf = (change: PasswordChange) => {
    if (change.salt === serverSalt) return "changed";
    if (change.isConfirmed && change.from === serverSalt) return "changed";
    // The password was changed elsewhere, whatever became of this change.
    if (change.from !== serverSalt || replaced.has(change.from)) return null;
    return change.refusal ? "unchanged" : "unknown";
  };
  const isShown = (change: PasswordChange) =>
    change.userId === userId &&
    change.dismissed !== statusOf(change) &&
    // The settings page shows how far it is.
    !(isRunning && running.salt === change.salt && running.step !== "unanswered");

  return (["unknown", "unchanged", "changed"] as const)
    // How earlier ones ended is over once another is made.
    .filter((status) => !isRunning || status === "unknown")
    .map((status) => ({
      status,
      changes: changes.filter(
        (change) => isShown(change) && statusOf(change) === status
      ),
    }))
    .filter(({ changes }) => changes.length);
}

export default passwordChangeSlice.reducer;
