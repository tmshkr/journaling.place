import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import type { AppState } from "./index";

/** How far a password change is, or how it ended. */
export interface PasswordChange {
  status:
    | "syncing"
    | "encrypting"
    | "sending"
    // The server may have carried it out, but hasn't said so.
    | "unknown"
    | "changed"
    // The old password goes on being the right one.
    | "unchanged"
    // Neither is: the right one was chosen on another device.
    | "changedElsewhere";
  /** Why it's unchanged, for the user. */
  reason?: string;
  /** The entry that the reason is about. */
  entryId?: string;
}

const passwordChangeSlice = createSlice({
  name: "passwordChange",
  initialState: null as PasswordChange | null,
  reducers: {
    // null once the user has dismissed how it ended.
    setPasswordChange: (_, action: PayloadAction<PasswordChange | null>) =>
      action.payload,
    /** For a change that no longer matters, whatever became of it. */
    clearUnknownPasswordChange: (state) =>
      state?.status === "unknown" ? null : state,
  },
});

export const { clearUnknownPasswordChange, setPasswordChange } =
  passwordChangeSlice.actions;

export const selectPasswordChange = (state: AppState) => state.passwordChange;

/** Whether another change has to wait, because this one isn't over. */
export const selectIsPasswordChanging = ({ passwordChange }: AppState) =>
  ["syncing", "encrypting", "sending", "unknown"].includes(
    passwordChange?.status ?? ""
  );

export default passwordChangeSlice.reducer;
