// What is copied, and how each value of a MongoDB document becomes one of a row.
import {
  JournalStatus,
  NotificationTopic,
} from "common/prisma/generated/client.ts";
import { Binary, type Document, ObjectId } from "mongodb";

export interface Problem {
  table: string;
  id: string;
  reason: string;
}

export type Row = { id: string } & Record<string, unknown>;

/** A document as a row, with whatever keeps Postgres from taking it. */
export interface Converted {
  row: Row;
  reasons: string[];
  /** Roughly the row's size. */
  bytes: number;
}

/** How to read a value, or `undefined` if Postgres wouldn't take it. */
interface Type {
  read(value: unknown): unknown;
  /** Completes "its <column> isn't …". */
  is: string;
}

const text: Type = {
  // Postgres can't store the character 0 in text.
  read: (value) =>
    typeof value === "string" && !value.includes("\0") ? value : undefined,
  is: "text that Postgres takes",
};
const time: Type = {
  read: (value) =>
    value instanceof Date && !Number.isNaN(value.getTime()) ? value : undefined,
  is: "a time",
};
const bytes: Type = {
  read: (value) =>
    value instanceof Binary ? new Uint8Array(value.value()) : undefined,
  is: "bytes",
};
const objectId: Type = {
  read: (value) =>
    value instanceof ObjectId ? value.toHexString() : undefined,
  is: "an ObjectId",
};
const integer: Type = {
  read: (value) =>
    Number.isInteger(value) && Math.abs(value as number) < 2 ** 31
      ? value
      : undefined,
  is: "an integer that Postgres takes",
};
const oneOf = (values: object): Type => ({
  read: (value) =>
    Object.values(values).includes(value as string) ? value : undefined,
  is: "one that Postgres takes",
});
const listOf = (type: Type): Type => ({
  read(value) {
    if (!Array.isArray(value)) return undefined;
    const items = value.map(type.read);
    return items.includes(undefined) ? undefined : items;
  },
  is: `a list, each ${type.is}`,
});

/** A field that may be missing or null, and is `fallback` then. */
const optional = (type: Type, fallback: unknown = null): Type => ({
  read: (value) => (value == null ? fallback : type.read(value)),
  is: type.is,
});

const times = { createdAt: time, updatedAt: time };

export interface Table {
  /** Of the collection and the table. */
  name: string;
  id: Type;
  /** By column. The field has the same name, unless `prepare` changes it. */
  columns: Record<string, Type>;
  /** Columns that no two rows may have the same values in. */
  unique: string[][];
  /** Turns the document's fields into ones named like the columns. */
  prepare?(document: Document): Document;
  /** Fields that aren't copied, on purpose. */
  dropped?: string[];
  /** What else Postgres, or the app, wouldn't take. */
  check?(row: Row, document: Document): string[];
}

/** In an order in which each row comes after those that it refers to. */
export const tables: Table[] = [
  {
    name: "User",
    id: objectId,
    columns: {
      name: optional(text),
      email: text,
      image: optional(text),
      emailVerified: { read: (value) => value, is: "true or false" },
      salt: optional(bytes),
      keyCheckCiphertext: optional(bytes),
      keyCheckIv: optional(bytes),
      syncSeq: optional(integer, 0),
      emailNotifications: optional(listOf(oneOf(NotificationTopic)), []),
      ...times,
    },
    unique: [["email"]],
    prepare: ({ isEmailVerified, emailVerified, keyCheck, ...others }) => ({
      ...others,
      // Better Auth wrote the first, and NextAuth the second, as a date.
      emailVerified: isEmailVerified === true || emailVerified != null,
      keyCheckCiphertext: keyCheck?.ciphertext,
      keyCheckIv: keyCheck?.iv,
    }),
    // About tabs from before local-first sync, which can't connect any more.
    dropped: ["legacyWritesBlocked"],
    check: (row) => [
      ...((row.keyCheckCiphertext === null) !== (row.keyCheckIv === null)
        ? ["it has only half of a keyCheck"]
        : []),
      ...(row.keyCheckCiphertext && !row.salt
        ? ["it has a keyCheck, but no salt"]
        : []),
    ],
  },
  {
    name: "Prompt",
    id: objectId,
    columns: {
      text,
      stub: optional(text),
      tags: optional(listOf(text), []),
      ...times,
    },
    unique: [["text"]],
  },
  {
    name: "Session",
    id: objectId,
    columns: {
      userId: objectId,
      token: text,
      expiresAt: time,
      ipAddress: optional(text),
      userAgent: optional(text),
      ...times,
    },
    unique: [["token"]],
  },
  {
    name: "Account",
    id: objectId,
    columns: {
      userId: objectId,
      accountId: text,
      providerId: text,
      accessToken: optional(text),
      refreshToken: optional(text),
      accessTokenExpiresAt: optional(time),
      refreshTokenExpiresAt: optional(time),
      scope: optional(text),
      idToken: optional(text),
      password: optional(text),
      ...times,
    },
    unique: [],
  },
  {
    name: "Verification",
    // Better Auth writes some with an id of its own.
    id: {
      read: (value) => objectId.read(value) ?? text.read(value),
      is: text.is,
    },
    columns: { identifier: text, value: text, expiresAt: time, ...times },
    unique: [],
  },
  {
    name: "Journal",
    id: objectId,
    columns: {
      authorId: objectId,
      promptId: optional(objectId),
      ciphertext: optional(bytes),
      iv: optional(bytes),
      status: oneOf(JournalStatus),
      trashedAt: optional(time),
      version: optional(integer, 0),
      syncSeq: integer,
      contentId: text,
      ...times,
    },
    unique: [["authorId", "syncSeq"]],
    // What the entry was like when it was numbered.
    dropped: ["stampedIv", "stampedStatus", "writtenAt"],
    check: (row) =>
      (row.ciphertext === null) !== (row.iv === null)
        ? ["it has only one of ciphertext and iv"]
        : [],
  },
];

// Code from before entries were numbered has written it since. Without a new
// number, a device could miss that.
function isNumbered({
  syncSeq,
  iv,
  stampedIv,
  status,
  stampedStatus,
}: Document) {
  const hex = (value: Binary | null | undefined) =>
    value ? Buffer.from(value.value()).toString("hex") : null;
  return (
    syncSeq != null && hex(iv) === hex(stampedIv) && status === stampedStatus
  );
}

/** Turns a document into a row, and says why Postgres wouldn't take that. */
export function convert(table: Table, document: Document): Converted {
  const reasons: string[] = [];
  const { _id, ...fields } = table.prepare?.(document) ?? document;

  const id = table.id.read(_id);
  if (id === undefined) reasons.push(`its id isn't ${table.id.is}`);
  const row: Row = { id: (id ?? String(_id)) as string };

  const numbered = table.name !== "Journal" || isNumbered(document);
  if (!numbered) reasons.push("it isn't numbered");

  for (const [name, type] of Object.entries(table.columns)) {
    row[name] = type.read(fields[name]);
    const isReported = name === "syncSeq" && !numbered;
    if (row[name] === undefined && !isReported) {
      reasons.push(`its ${name} isn't ${type.is}`);
    }
  }

  const known = [...Object.keys(table.columns), ...(table.dropped ?? [])];
  for (const name of Object.keys(fields)) {
    if (!known.includes(name)) {
      reasons.push(`it has a field that isn't copied: ${name}`);
    }
  }
  reasons.push(...(table.check?.(row, document) ?? []));

  const { ciphertext } = row;
  const size = ciphertext instanceof Uint8Array ? ciphertext.length : 0;
  return { row, reasons, bytes: size };
}
