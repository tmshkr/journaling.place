import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { useSelector } from "react-redux";
import type { SetAsideEntry, SetAsideReason } from "src/services/sync/database";
import type { AppState } from "./index";

/** A version of an entry for the user to review, without its text. */
export type SetAsideVersion = Pick<
  SetAsideEntry,
  "id" | "entryId" | "createdAt"
> & { reason: SetAsideReason };

const initialState: { versions: SetAsideVersion[] } = { versions: [] };

export const setAsideSlice = createSlice({
  name: "setAside",
  initialState,
  reducers: {
    setVersions: (state, action: PayloadAction<SetAsideVersion[]>) => {
      state.versions = action.payload;
    },
  },
});

export const { setVersions } = setAsideSlice.actions;

export const selectSetAside = (state: AppState) => state.setAside.versions;

/**
 * The versions of the account's entries that were set aside on this device,
 * those of one entry after each other. It's here, and not with the other sync
 * code, because every page uses it and that code brings RxDB along.
 */
export const useSetAside = () => useSelector(selectSetAside);

export default setAsideSlice.reducer;
