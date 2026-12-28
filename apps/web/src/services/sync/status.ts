// What the status icon says about syncing.
import { store } from "src/store";
import { setNetworkStatus } from "src/store/network";

interface SyncState {
  /** How many entries have changes that the server hasn't confirmed. */
  unsynced: number;
  connected: boolean;
  /** Something couldn't be synced though there is a connection. */
  failed: boolean;
}

/** The status to show, which only matters while something is unsynced. */
export function syncStatus({ unsynced, connected, failed }: SyncState) {
  if (unsynced === 0) return "succeeded";
  if (!connected) return "saved";
  return failed ? "failed" : "pending";
}

const initialState = {
  unsynced: 0,
  /** It isn't known yet whether the server has something newer. */
  isChecking: true,
  /** How many entries the server refuses, or this device can't send. */
  refused: 0,
  connected: true,
  syncFailed: false,
};
let state = initialState;

/** Changes some of what the status depends on, and shows the new status. */
export function updateSyncStatus(changes: Partial<typeof initialState>) {
  state = { ...state, ...changes };
  const { unsynced, isChecking, refused, connected, syncFailed } = state;
  const status = syncStatus({
    unsynced: unsynced + (isChecking ? 1 : 0),
    connected,
    failed: syncFailed || refused > 0,
  });
  store.dispatch(setNetworkStatus(status));
}

/** Forgets the account's state, before another one is opened. */
export function resetSyncStatus() {
  state = initialState;
  store.dispatch(setNetworkStatus("idle"));
}
