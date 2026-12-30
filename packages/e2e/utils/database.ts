import { randomBytes, randomUUID } from "crypto";
import { env } from "@repo/env";
import { Pool } from "pg";

type User = {
  id: string;
  email: string;
  emailVerified: boolean;
  salt: Buffer | null;
  keyCheckCiphertext: Buffer | null;
  keyCheckIv: Buffer | null;
};

type Journal = {
  id: string;
  authorId: string;
  status: "ACTIVE" | "TRASHED" | "DELETED";
  ciphertext: Buffer | null;
  iv: Buffer | null;
  version: number;
  contentId: string;
  createdAt: Date;
  updatedAt: Date;
};

type Session = { id: string; userId: string; token: string };
type Prompt = { id: string; text: string };

/** The values that columns must have. With an array, any of its values. */
type Where<Row> = { [Column in keyof Row]?: Row[Column] | Row[Column][] };

/** One table of the app's database. */
class Table<Row> {
  constructor(
    private pool: Pool,
    private name: string,
  ) {}

  /** The first row that matches, or null. */
  async find(where: Where<Row>): Promise<Row | null> {
    const { rows } = await this.run("SELECT *", where);
    return rows[0] ?? null;
  }

  async findAll(where: Where<Row>): Promise<Row[]> {
    return (await this.run("SELECT *", where)).rows;
  }

  async count(where: Where<Row>): Promise<number> {
    return (await this.findAll(where)).length;
  }

  /** Deletes the rows that match, and returns how many there were. */
  async delete(where: Where<Row>): Promise<number> {
    return (await this.run("DELETE", where)).rowCount ?? 0;
  }

  private run(verb: "SELECT *" | "DELETE", where: Where<Row>) {
    const columns = Object.keys(where);
    // Without a condition, it would delete everything.
    if (!columns.length) throw new Error(`Which rows of ${this.name}?`);
    const values = Object.values(where);
    if (values.includes(undefined)) {
      throw new Error(`A value to look for in ${this.name} is undefined`);
    }
    const conditions = columns.map(
      (column, index) => `"${column}" = ANY($${index + 1})`,
    );
    return this.pool.query(
      `${verb} FROM "${this.name}" WHERE ${conditions.join(" AND ")}`,
      values.map((value) => (Array.isArray(value) ? value : [value])),
    );
  }
}

/**
 * The app's database, for what a test can't see or do in the app. Call `close`
 * after the last test.
 */
export class Database {
  private pool = new Pool({ connectionString: env.DATABASE_URL, max: 2 });

  users = new Table<User>(this.pool, "User");
  journals = new Table<Journal>(this.pool, "Journal");
  sessions = new Table<Session>(this.pool, "Session");

  close() {
    return this.pool.end();
  }

  /**
   * Adds an entry with the author's next number, as the server would, and
   * returns its id. Devices only hear of it with the next change.
   */
  async insertJournal({
    authorId,
    ciphertext = null,
    iv = null,
    status = "ACTIVE",
    createdAt = new Date(),
    updatedAt = createdAt,
  }: Pick<Journal, "authorId"> & Partial<Journal>): Promise<string> {
    const id = randomBytes(12).toString("hex");
    await this.pool.query(
      `WITH author AS (
         UPDATE "User" SET "syncSeq" = "syncSeq" + 1
         WHERE id = $2 RETURNING id, "syncSeq"
       )
       INSERT INTO "Journal" (
         id, "authorId", "syncSeq", version, "contentId",
         ciphertext, iv, status, "createdAt", "updatedAt"
       )
       SELECT $1, id, "syncSeq", 1, $3, $4, $5, $6, $7, $8 FROM author`,
      [
        id,
        authorId,
        randomUUID(),
        ciphertext,
        iv,
        status,
        createdAt,
        updatedAt,
      ],
    );
    return id;
  }

  /** Replaces a user's key check with that of `from`, or removes it. */
  async setKeyCheck({
    userId,
    from,
  }: {
    userId: string;
    from: Pick<User, "keyCheckCiphertext" | "keyCheckIv"> | null;
  }) {
    await this.pool.query(
      `UPDATE "User" SET "keyCheckCiphertext" = $2, "keyCheckIv" = $3
       WHERE id = $1`,
      [userId, from?.keyCheckCiphertext ?? null, from?.keyCheckIv ?? null],
    );
  }

  /** Makes the user's address one that hasn't been verified yet. */
  async unverifyEmail(userId: string) {
    await this.pool.query(
      `UPDATE "User" SET "emailVerified" = false WHERE id = $1`,
      [userId],
    );
  }

  /** Removes a user's entries and password, and returns how many entries. */
  async resetUser(userId: string): Promise<number> {
    const deleted = await this.journals.delete({ authorId: userId });
    await this.pool.query(
      `UPDATE "User"
       SET salt = NULL, "keyCheckCiphertext" = NULL, "keyCheckIv" = NULL
       WHERE id = $1`,
      [userId],
    );
    return deleted;
  }

  /** Takes the sign-in link that the app wrote for TEST_USER_EMAIL, if any. */
  async takeSignInLink(email: string): Promise<string | undefined> {
    const { rows } = await this.pool.query<{ url: string }>(
      `DELETE FROM "TestSignInLink" WHERE email = $1 RETURNING url`,
      [email],
    );
    return rows[0]?.url;
  }

  async findLongestPrompt(): Promise<Prompt> {
    const { rows } = await this.pool.query<Prompt>(
      `SELECT id, text FROM "Prompt" ORDER BY length(text) DESC LIMIT 1`,
    );
    return rows[0];
  }
}
