import { env } from "@repo/env";
import { prisma as created } from "common/prisma/client";

// Kept across the module reloads of `next dev`, or each would open its own
// connections to the database.
const globalForPrisma = globalThis as { prisma?: typeof created };

export const prisma = globalForPrisma.prisma ?? created;

if (env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
