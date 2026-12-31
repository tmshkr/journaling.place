import type { Prisma } from "common/prisma/generated/client.ts";
import type { Row } from "./tables.ts";

/** What the script needs of a table, which Prisma types for each by itself. */
interface Rows {
  count(): Promise<number>;
  createMany(options: { data: Row[] }): Promise<unknown>;
  findMany(options: {
    where?: { id: { in: string[] } };
    select?: { id: true };
  }): Promise<Row[]>;
}

/** The rows of the table with that name. */
export function rowsOf(prisma: Prisma.TransactionClient, name: string): Rows {
  const model = name[0].toLowerCase() + name.slice(1);
  return prisma[model as "user"] as unknown as Rows;
}
