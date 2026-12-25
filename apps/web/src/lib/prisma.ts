import { PrismaClient } from "@prisma/client";
import { env } from "@repo/env";

const globalForPrisma = global as unknown as { prisma: PrismaClient };

export const prisma =
  globalForPrisma.prisma ||
  new PrismaClient({
    // log: ["query"],
  });

if (env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
