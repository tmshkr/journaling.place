import { router } from "./index.ts";
import { journalRouter } from "./journal/journalRouter.ts";
import { userRouter } from "./user/userRouter.ts";

export const appRouter = router({
  journal: journalRouter,
  user: userRouter,
});

export type AppRouter = typeof appRouter;
