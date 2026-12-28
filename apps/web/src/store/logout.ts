import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import type { AppState } from "./index";

/** What logging out would leave on this device, or lose. */
export interface Unsynced {
  /** Entries with changes that the server doesn't have, `unsaved` included. */
  edits: number;
  /** Versions that were set aside, which are never synced. */
  setAside: number;
  /** Entries with typed text that couldn't even be stored on this device. */
  unsaved: number;
  /** False if something kept the app from counting, so there may be more. */
  isCertain: boolean;
}

export interface LogoutState {
  isRunning: boolean;
  /** Why the last try failed. The user is still logged in then. */
  failure: "offline" | "server" | null;
  /** What LogoutWarning tells. */
  unsynced: Unsynced | null;
  /** The user has logged out, and nothing of the entries may be shown. */
  arePagesHidden: boolean;
}

const initialState: LogoutState = {
  isRunning: false,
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
    logoutFailed: (
      state,
      action: PayloadAction<NonNullable<LogoutState["failure"]>>
    ) => {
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
  startLogout,
  warnBeforeLogout,
} = logoutSlice.actions;

export const selectLogout = (state: AppState) => state.logout;

export default logoutSlice.reducer;
