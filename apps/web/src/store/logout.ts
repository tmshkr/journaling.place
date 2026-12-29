import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import type { AppState } from "./index";

/** What logging out would leave on this device, or lose. */
export interface Unsynced {
  /** Entries with changes that the server doesn't have, `unsaved` included. */
  edits: number;
  /** How many of them the server doesn't accept, so that they never sync. */
  refused: number;
  /** Versions that were set aside, which are never synced. */
  setAside: number;
  /** How many of them for each reason. */
  setAsideBecause: Record<"edited" | "deleted" | "locked", number>;
  /** Entries with typed text that couldn't even be stored on this device. */
  unsaved: number;
  /** False if something kept the app from counting, so there may be more. */
  isCertain: boolean;
  /** Another tab doesn't answer, and may have text that isn't stored. */
  isTabSilent: boolean;
  /** A password change may still go through. */
  isPasswordUnknown: boolean;
}

/**
 * Why logging out failed: there is no connection, the server didn't confirm it,
 * the server says that the user is still signed in, the password is being
 * changed, or a dialog needed an answer.
 */
export type LogoutFailure =
  | "offline"
  | "server"
  | "signedIn"
  | "passwordChange"
  | "dialog";

export interface LogoutState {
  isRunning: boolean;
  /** The user is logging out in another tab. */
  isRunningElsewhere: boolean;
  /** Why the last try failed. */
  failure: LogoutFailure | null;
  /** What LogoutWarning tells. */
  unsynced: Unsynced | null;
  /** The user has logged out, and nothing of the entries may be shown. */
  arePagesHidden: boolean;
}

const initialState: LogoutState = {
  isRunning: false,
  isRunningElsewhere: false,
  failure: null,
  unsynced: null,
  arePagesHidden: false,
};

export const logoutSlice = createSlice({
  name: "logout",
  initialState,
  reducers: {
    startLogout: (state) => {
      state.isRunning = true;
      state.failure = null;
    },
    warnBeforeLogout: (state, action: PayloadAction<Unsynced>) => {
      state.isRunning = false;
      state.unsynced = action.payload;
    },
    setRunningElsewhere: (state, action: PayloadAction<boolean>) => {
      state.isRunningElsewhere = action.payload;
    },
    logoutFailed: (state, action: PayloadAction<LogoutFailure>) => {
      state.isRunning = false;
      state.failure = action.payload;
    },
    dismissLogoutFailure: (state) => {
      state.failure = null;
    },
    hidePages: (state) => {
      state.arePagesHidden = true;
    },
  },
});

export const {
  dismissLogoutFailure,
  hidePages,
  logoutFailed,
  setRunningElsewhere,
  startLogout,
  warnBeforeLogout,
} = logoutSlice.actions;

export const selectLogout = (state: AppState) => state.logout;

/**
 * Whether the user is logging out, in any tab. Nothing can be typed meanwhile,
 * because it could come too late to be stored.
 */
export const selectIsLoggingOut = ({ logout }: AppState) =>
  logout.isRunning || logout.isRunningElsewhere;

export default logoutSlice.reducer;
