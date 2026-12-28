import { changePassword } from "./changePassword.ts";
import { changes } from "./changes.ts";
import { pull } from "./pull.ts";
import { push } from "./push.ts";

export const syncRouter = { changePassword, changes, pull, push };
