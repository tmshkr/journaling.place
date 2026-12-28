import {
  createSelector,
  createSlice,
  type PayloadAction,
} from "@reduxjs/toolkit";
import type { AppState } from "./index";

export interface ModalState {
  name: string | null;
  isVisible: boolean;
  keepOpen: boolean;
  // The entry that DeleteEntryModal is about.
  journalId: string | null;
  // How many edits on this device need an earlier password to be synced.
  lockedEdits: number;
}

const initialState: ModalState = {
  name: null,
  isVisible: false,
  keepOpen: false,
  journalId: null,
  lockedEdits: 0,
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
    setLockedEdits: (state, action: PayloadAction<number>) => {
      state.lockedEdits = action.payload;
    },
  },
});

export const { setLockedEdits, setModal } = modalSlice.actions;
/**
 * The dialog to show. The one that asks for an earlier password waits until no
 * other is open, such as the one that asks for the current password.
 */
export const selectModal = createSelector(
  (state: AppState) => state.modal,
  (modal): ModalState =>
    modal.isVisible || !modal.lockedEdits
      ? modal
      : {
          ...modal,
          name: "PreviousPassword",
          isVisible: true,
          keepOpen: true,
        }
);
export default modalSlice.reducer;
