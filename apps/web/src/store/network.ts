import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import type { AppState } from "./index";

export enum NetworkStatus {
  idle = "idle",
  pending = "pending",
  succeeded = "succeeded",
  // The changes are on this device, and there is no connection to sync them.
  saved = "saved",
  failed = "failed",
}
export interface NetworkState {
  status: NetworkStatus;
  // The journal can't be opened until the server answers.
  isWaitingForServer: boolean;
}

const initialState: NetworkState = {
  status: NetworkStatus.idle,
  isWaitingForServer: false,
};

export const networkSlice = createSlice({
  name: "network",
  initialState,
  // The `reducers` field lets us define reducers and generate associated actions
  reducers: {
    setNetworkStatus: (state, action) => {
      state.status = action.payload;
    },
    setWaitingForServer: (state, action: PayloadAction<boolean>) => {
      state.isWaitingForServer = action.payload;
    },
  },
});

export const { setNetworkStatus, setWaitingForServer } = networkSlice.actions;

// The function below is called a selector and allows us to select a value from
// the state. Selectors can also be defined inline where they're used instead of
// in the slice file. For example: `useSelector((state: RootState) => state.counter.value)`
export const selectNetworkStatus = (state: AppState) => state.network.status;
export const selectIsWaitingForServer = (state: AppState) =>
  state.network.isWaitingForServer;

export default networkSlice.reducer;
