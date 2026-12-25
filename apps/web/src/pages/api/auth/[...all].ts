import { toNodeHandler } from "better-auth/node";
import { auth } from "src/auth/auth";

// Better Auth reads the request body itself.
export const config = { api: { bodyParser: false } };

export default toNodeHandler(auth.handler);
