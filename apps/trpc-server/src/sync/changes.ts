import { eventIterator } from "@orpc/server";
import { z } from "zod";
import { authorizedProcedure } from "../index.ts";

/**
 * Sends an event when the user's entries may have changed: one as soon as it's
 * watching for changes, and one after each. An event carries nothing, and only
 * means "pull from your own checkpoint".
 */
export const changes = authorizedProcedure
  .output(eventIterator(z.literal("changed")))
  .handler(async function* ({ context, signal }) {
    // One event waits at most, however slowly the client takes them.
    let waiting = false;
    let wake = () => {};
    // A client that leaves while nothing changes has to end the wait.
    signal?.addEventListener("abort", () => wake());
    const unsubscribe = context.signals.subscribe(context.user.id, () => {
      waiting = true;
      wake();
    });

    try {
      while (!signal?.aborted) {
        if (!waiting) {
          await new Promise<void>((resolve) => (wake = resolve));
          continue;
        }
        waiting = false;
        yield "changed" as const;
      }
    } finally {
      unsubscribe();
    }
  });
