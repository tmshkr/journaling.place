import { eventIterator } from "@orpc/server";
import { z } from "zod";
import { authorizedProcedure } from "../index.ts";

/**
 * Sends an event when the user's entries may have changed, so that the client
 * pulls them: one as soon as it's watching for changes, and one after each.
 */
export const changes = authorizedProcedure
  .output(eventIterator(z.object({ seq: z.number().int().nonnegative() })))
  .handler(async function* ({ context, signal }) {
    // Only the latest event waits, however slowly the client takes them.
    let waiting: number | undefined;
    let wake = () => {};
    // A client that leaves while nothing changes has to end the wait.
    signal?.addEventListener("abort", () => wake());
    const unsubscribe = context.signals.subscribe(context.user.id, (seq) => {
      waiting = seq;
      wake();
    });

    try {
      while (!signal?.aborted) {
        if (waiting === undefined) {
          await new Promise<void>((resolve) => (wake = resolve));
          continue;
        }
        const seq = waiting;
        waiting = undefined;
        yield { seq };
      }
    } finally {
      unsubscribe();
    }
  });
