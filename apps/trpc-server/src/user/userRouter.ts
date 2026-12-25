import { router } from "../index.ts";
import { updatePassword } from "./updatePassword.ts";
import { setSalt } from "./setSalt.ts";
import { updateNotifications } from "./updateNotifications.ts";

export const userRouter = router({
  updatePassword,
  setSalt,
  updateNotifications,
});
