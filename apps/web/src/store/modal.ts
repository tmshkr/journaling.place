import {
  createSelector,
  createSlice,
  type PayloadAction,
} from "@reduxjs/toolkit";
import type { AppState } from "./index";

/** Edits on this device that need an earlier password to be synced. */
export interface LockedEdits {
  count: number;
  /** How many of them are of entries that the server never had. */
  neverSynced: number;
}

export interface ModalState {
  name: string | null;
  isVisible: boolean;
  keepOpen: boolean;
  // The entry that DeleteEntryModal is about.
  journalId: string | null;
  // What PreviousPassword is about.
  lockedEdits: LockedEdits;
}

const initialState: ModalState = {
  name: null,
  isVisible: false,
  keepOpen: false,
  journalId: null,
  lockedEdits: { count: 0, neverSynced: 0 },
};

export const modalSlice = createSlice({
  name: "modal",
  initialState,
  reducers: {
    setModal: (state, action) => {
      for (const key in action.payload) {
        state[key] = action.payload[key];
      }
    },
    /** Closes the dialog with that name, if it's the one that is open. */
    closeModal: (state, action: PayloadAction<string>) => {
      if (state.name === action.payload) state.isVisible = false;
    },
    setLockedEdits: (state, action: PayloadAction<LockedEdits>) => {
      state.lockedEdits = action.payload;
    },
  },
});

export const { closeModal, setLockedEdits, setModal } = modalSlice.actions;
/**
 * The dialog to show. The warning before a logout covers any other one, also
 * one that can't be closed, which is there again afterwards. The dialog that
 * asks for an earlier password waits until no other is open, such as the one
 * that asks for the current password.
 */
export const selectModal = createSelector(
  (state: AppState) => state.modal,
  (state: AppState) => state.logout.isWarningOpen,
  (modal, isWarningOpen): ModalState => {
    if (isWarningOpen) {
      return {
        ...modal,
        name: "LogoutWarning",
        isVisible: true,
        keepOpen: false,
      };
    }
    if (modal.isVisible || !modal.lockedEdits.count) return modal;
    return {
      ...modal,
      name: "PreviousPassword",
      isVisible: true,
      keepOpen: true,
    };
  }
);
export default modalSlice.reducer;
