import { journalRouter } from "./journal/journalRouter.ts";
import { syncRouter } from "./sync/index.ts";
import { userRouter } from "./user/userRouter.ts";

export const appRouter = {
  journal: journalRouter,
  sync: syncRouter,
  user: userRouter,
};

export type AppRouter = typeof appRouter;
