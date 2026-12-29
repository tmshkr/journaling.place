import { changePassword } from "./changePassword.ts";
import { changes } from "./changes.ts";
import { addKeyCheck, getKeyCheck } from "./keyCheck.ts";
import { pull } from "./pull.ts";
import { push } from "./push.ts";

export const syncRouter = {
  addKeyCheck,
  changePassword,
  changes,
  getKeyCheck,
  pull,
  push,
};
