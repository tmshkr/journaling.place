// The database's documents as the MongoDB driver reads and writes them. They
// follow from prisma/schema.prisma, so renaming or removing a field there makes
// the type check fail wherever the driver uses it.
import type { Journal, KeyCheck, Prompt, User } from "@prisma/client";
import type { Binary, ObjectId } from "mongodb";

/** What the driver has in place of a value that Prisma returns. */
type Stored<Value> = Value extends Uint8Array
  ? Binary
  : Value extends KeyCheck
    ? KeyCheckDocument
    : Value;

/** The names of the fields that can be null, and so are optional in the schema. */
type OptionalIn<Model> = {
  [Name in keyof Model]: null extends Model[Name] ? Name : never;
}[keyof Model];

/** The fields of a model, with their values as the driver has them. */
type Fields<Model, Relation> = {
  [Name in keyof Model]: Name extends Relation
    ? ObjectId | Extract<Model[Name], null>
    : Stored<Model[Name]>;
};

/**
 * The document of a model. A field that the schema calls optional may be
 * missing from it. What the schema doesn't tell has to be named:
 *
 * - `Relation`: the ids of other documents, which are strings in Prisma's types.
 * - `Newer`: the fields that every new document has, but that may be missing
 *   from those from before they were added.
 */
type DocumentOf<
  Model extends { id: string },
  Relation extends keyof Model,
  Newer extends keyof Model,
> = { _id: ObjectId } & Fields<
  Omit<Model, "id" | Newer | OptionalIn<Model>>,
  Relation
> &
  Partial<Fields<Pick<Model, Newer | OptionalIn<Model>>, Relation>>;

/** A user's `keyCheck`. */
export type KeyCheckDocument = Fields<KeyCheck, never>;

/** Whatever writes its `salt` also has to write `keyCheck`, or unset it. */
export interface UserDocument
  extends DocumentOf<
    User,
    never,
    "emailNotifications" | "syncSeq" | "legacyWritesBlocked"
  > {}

/** An entry. Only userWrite and its callers may write one. */
export interface JournalDocument
  extends DocumentOf<Journal, "authorId" | "promptId", "version"> {}

/** A journaling prompt. */
export interface PromptDocument extends DocumentOf<Prompt, never, never> {}
