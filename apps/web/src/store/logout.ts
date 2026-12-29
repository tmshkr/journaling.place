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
  /** A password change may still go through, or that can't be told. */
  isPasswordUnknown: boolean;
}

/**
 * Why logging out failed:
 * - `offline`: there is no connection.
 * - `notAsked`: the server couldn't be reached to ask for it.
 * - `server`: the server may have been asked, and it isn't known whether it has
 *   done it.
 * - `late`: the user is still signed in, but the server may still do it.
 * - `signedIn`: the user is still signed in, and that won't change by itself.
 * - `passwordChange`: the password is being changed.
 * - `busy`: another tab is logging out, or making way for another account.
 */
export type LogoutFailure =
  | "offline"
  | "notAsked"
  | "server"
  | "late"
  | "signedIn"
  | "passwordChange"
  | "busy";

export interface LogoutState {
  isRunning: boolean;
  /** The user is logging out in another tab. */
  isRunningElsewhere: boolean;
  /**
   * Another tab has text of the account that was signed in before, which has to
   * be stored before this one's entries are opened.
   */
  isWaitingForOtherTab: boolean;
  /** Why the last try failed. */
  failure: LogoutFailure | null;
  /** What LogoutWarning tells. */
  unsynced: Unsynced | null;
  /** LogoutWarning is open, over any other dialog. */
  isWarningOpen: boolean;
  /**
   * The user is asked whether to give up text that isn't stored, while another
   * account is signed in.
   */
  isAskingToDiscard: boolean;
  /** The user has logged out, and nothing of the entries may be shown. */
  arePagesHidden: boolean;
}

const initialState: LogoutState = {
  isRunning: false,
  isRunningElsewhere: false,
  isWaitingForOtherTab: false,
  failure: null,
  unsynced: null,
  isWarningOpen: false,
  isAskingToDiscard: false,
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
      state.isWarningOpen = true;
    },
    closeLogoutWarning: (state) => {
      state.isWarningOpen = false;
    },
    setRunningElsewhere: (state, action: PayloadAction<boolean>) => {
      state.isRunningElsewhere = action.payload;
    },
    setWaitingForOtherTab: (state, action: PayloadAction<boolean>) => {
      state.isWaitingForOtherTab = action.payload;
    },
    logoutFailed: (state, action: PayloadAction<LogoutFailure>) => {
      state.isRunning = false;
      state.failure = action.payload;
    },
    /** It wasn't this user's session that would have ended. */
    stopLogout: (state) => {
      state.isRunning = false;
      state.isWarningOpen = false;
    },
    /** The server can't carry out an earlier sign-out any more. */
    noteStillSignedIn: (state) => {
      const isOutdated = state.failure === "late" || state.failure === "server";
      if (isOutdated) state.failure = "signedIn";
    },
    askToDiscard: (state, action: PayloadAction<boolean>) => {
      state.isAskingToDiscard = action.payload;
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
  askToDiscard,
  closeLogoutWarning,
  dismissLogoutFailure,
  hidePages,
  logoutFailed,
  noteStillSignedIn,
  setRunningElsewhere,
  setWaitingForOtherTab,
  startLogout,
  stopLogout,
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
