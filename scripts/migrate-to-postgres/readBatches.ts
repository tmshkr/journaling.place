import type { Db } from "mongodb";
import { type Converted, convert, type Table } from "./tables.ts";

/** An entry can have 16 MiB, so a batch is at most twice that. */
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_ROWS = 1000;

/** Reads a collection as rows, some at a time, so that they fit in memory. */
export async function* readBatches({
  mongo,
  table,
}: {
  mongo: Db;
  table: Table;
}): AsyncGenerator<Converted[]> {
  let batch: Converted[] = [];
  let bytes = 0;
  const documents = mongo.collection(table.name).find().sort({ _id: 1 });
  for await (const document of documents) {
    const converted = convert(table, document);
    batch.push(converted);
    bytes += converted.bytes;
    if (bytes >= MAX_BYTES || batch.length >= MAX_ROWS) {
      yield batch;
      batch = [];
      bytes = 0;
    }
  }
  if (batch.length) yield batch;
}
