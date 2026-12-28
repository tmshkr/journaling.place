import { journalRouter } from "./journal/journalRouter.ts";
import { userRouter } from "./user/userRouter.ts";

export const appRouter = {
  journal: journalRouter,
  user: userRouter,
};

export type AppRouter = typeof appRouter;
