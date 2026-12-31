import type { LockedEdits } from "src/store/modal";

/**
 * What becomes of the edits that need an earlier password if the user skips
 * entering it. One of an entry that never synced has no other version to show.
 */
export function skippingText({ count, neverSynced }: LockedEdits) {
  const isOne = count === 1;
  const stays = `If you skip this, ${
    isOne ? "it stays" : "they stay"
  } on this device, encrypted,`;
  if (neverSynced === count) {
    return `${stays} but ${
      isOne ? "isn't" : "aren't"
    } in your journal any more, because ${
      isOne ? "it was" : "they were"
    } never synced.`;
  }
  const shown = `${stays} and the synced ${
    isOne ? "version is" : "versions are"
  } shown instead.`;
  if (!neverSynced) return shown;
  const [were, are] = neverSynced === 1 ? ["was", "isn't"] : ["were", "aren't"];
  return `${shown} ${neverSynced} of them ${were} never synced, and ${are} in your journal any more.`;
}
