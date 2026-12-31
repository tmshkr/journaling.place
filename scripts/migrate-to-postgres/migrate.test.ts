import { randomBytes, randomUUID } from "node:crypto";
import { env } from "@repo/env";
import { MAX_CIPHERTEXT_BYTES } from "common/sync/schemas.ts";
import { Binary, type Document, MongoClient, ObjectId } from "mongodb";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createPostgresTest } from "../../apps/trpc-server/src/postgresTest.ts";
import { compare } from "./compare.ts";
import { copy } from "./copy.ts";
import { findProblems } from "./findProblems.ts";
import { migrate } from "./migrate.ts";

const { prisma } = createPostgresTest();

const mongoClient = new MongoClient(env.TEST_MONGO_URI);
const mongo = mongoClient.db(`jp_test_${randomUUID().slice(0, 8)}`);

afterAll(async () => {
  await mongo.dropDatabase();
  await mongoClient.close();
});

beforeEach(async () => {
  await mongo.dropDatabase();
  await prisma.$executeRaw`
    TRUNCATE "User", "Session", "Account", "Verification", "Prompt", "Journal"`;
});

// With milliseconds, and on both sides of a change to summer time.
const winter = new Date("2024-01-31T23:59:59.987Z");
const summer = new Date("2026-07-01T00:00:00.001Z");

const add = async (table: string, document: Document) => {
  await mongo.collection(table).insertOne(document);
  return document;
};

const addUser = (fields: Document = {}) =>
  add("User", {
    _id: new ObjectId(),
    email: `${randomUUID()}@example.com`,
    isEmailVerified: true,
    salt: new Binary(randomBytes(16)),
    syncSeq: 100,
    emailNotifications: [],
    createdAt: winter,
    updatedAt: summer,
    ...fields,
  });

let lastSeq = 0;

const addJournal = (author: Document, fields: Document = {}) => {
  const iv = new Binary(randomBytes(12));
  const status = "ACTIVE";
  return add("Journal", {
    _id: new ObjectId(),
    authorId: author._id,
    ciphertext: new Binary(randomBytes(40)),
    iv,
    status,
    version: 3,
    syncSeq: (lastSeq++ % 99) + 1,
    contentId: randomUUID(),
    stampedIv: fields.iv ?? iv,
    stampedStatus: fields.status ?? status,
    writtenAt: summer,
    createdAt: winter,
    updatedAt: summer,
    ...fields,
  });
};

const bytes = (binary: Binary) => new Uint8Array(binary.buffer);

/** One of each kind of document, with every field that it can have. */
async function addEverything() {
  const user = await addUser({
    name: "Zoë 📓",
    image: "https://example.com/zoë.png",
    emailVerified: winter,
    keyCheck: {
      ciphertext: new Binary(randomBytes(30)),
      iv: new Binary(randomBytes(12)),
    },
    legacyWritesBlocked: true,
    emailNotifications: ["prompt_of_the_day"],
  });
  const session = await add("Session", {
    _id: new ObjectId(),
    userId: user._id,
    token: randomUUID(),
    expiresAt: summer,
    ipAddress: "203.0.113.7",
    userAgent: "Mozilla/5.0",
    createdAt: winter,
    updatedAt: summer,
  });
  const account = await add("Account", {
    _id: new ObjectId(),
    userId: user._id,
    accountId: "account",
    providerId: "provider",
    accessToken: "access",
    refreshToken: "refresh",
    accessTokenExpiresAt: winter,
    refreshTokenExpiresAt: summer,
    scope: "scope",
    idToken: "id",
    password: "password",
    createdAt: winter,
    updatedAt: summer,
  });
  const verification = await add("Verification", {
    _id: "an id that isn't an ObjectId",
    identifier: "a hash",
    value: '{"email":"someone@example.com"}',
    expiresAt: summer,
    createdAt: winter,
    updatedAt: summer,
  });
  const prompt = await add("Prompt", {
    _id: new ObjectId(),
    text: "What’s on your mind?",
    stub: "On my mind",
    tags: ["one", "two"],
    createdAt: winter,
    updatedAt: summer,
  });
  const journal = await addJournal(user, {
    promptId: prompt._id,
    status: "TRASHED",
    trashedAt: summer,
  });
  return { user, session, account, verification, prompt, journal };
}

/** Problems without their order, which isn't promised. */
const sorted = (problems: { table: string; id: string; reason: string }[]) =>
  problems.map(({ table, id, reason }) => `${table} ${id}: ${reason}`).sort();

const countUsers = () => prisma.user.count();

describe("copy", () => {
  it("copies every kind of document unchanged", async () => {
    const { user, session, account, verification, prompt, journal } =
      await addEverything();

    await copy({ mongo, prisma });

    expect(await prisma.user.findMany()).toEqual([
      {
        id: String(user._id),
        name: "Zoë 📓",
        email: user.email,
        image: "https://example.com/zoë.png",
        emailVerified: true,
        salt: bytes(user.salt),
        keyCheckCiphertext: bytes(user.keyCheck.ciphertext),
        keyCheckIv: bytes(user.keyCheck.iv),
        syncSeq: 100,
        emailNotifications: ["prompt_of_the_day"],
        createdAt: winter,
        updatedAt: summer,
      },
    ]);
    const { _id: sessionId, ...sessionFields } = session;
    expect(await prisma.session.findMany()).toEqual([
      { ...sessionFields, id: String(sessionId), userId: String(user._id) },
    ]);
    const { _id: accountRowId, ...accountFields } = account;
    expect(await prisma.account.findMany()).toEqual([
      { ...accountFields, id: String(accountRowId), userId: String(user._id) },
    ]);
    const { _id: verificationId, ...verificationFields } = verification;
    expect(await prisma.verification.findMany()).toEqual([
      { ...verificationFields, id: verificationId },
    ]);
    const { _id: promptId, ...promptFields } = prompt;
    expect(await prisma.prompt.findMany()).toEqual([
      { ...promptFields, id: String(promptId) },
    ]);
    expect(await prisma.journal.findMany()).toEqual([
      {
        id: String(journal._id),
        authorId: String(user._id),
        promptId: String(promptId),
        ciphertext: bytes(journal.ciphertext),
        iv: bytes(journal.iv),
        status: "TRASHED",
        trashedAt: summer,
        version: 3,
        syncSeq: journal.syncSeq,
        contentId: journal.contentId,
        createdAt: winter,
        updatedAt: summer,
      },
    ]);
  });

  it("copies what is missing or null as null, or as what the app takes it for", async () => {
    const user = await addUser({ salt: null, syncSeq: undefined });
    await mongo
      .collection("User")
      .updateOne(
        { _id: user._id },
        { $unset: { salt: "", syncSeq: "", emailNotifications: "" } },
      );
    const deleted = await addJournal(user, {
      ciphertext: null,
      iv: null,
      stampedIv: undefined,
      status: "DELETED",
      promptId: null,
      syncSeq: 0,
      version: undefined,
    });
    await mongo
      .collection("Journal")
      .updateOne(
        { _id: deleted._id },
        { $unset: { ciphertext: "", stampedIv: "", version: "" } },
      );

    expect(await findProblems({ mongo, prisma })).toEqual([]);
    await copy({ mongo, prisma });

    expect(await prisma.user.findFirst()).toMatchObject({
      name: null,
      image: null,
      salt: null,
      keyCheckCiphertext: null,
      keyCheckIv: null,
      syncSeq: 0,
      emailNotifications: [],
    });
    expect(await prisma.journal.findFirst()).toMatchObject({
      ciphertext: null,
      iv: null,
      promptId: null,
      trashedAt: null,
      version: 0,
    });
    expect(await compare({ mongo, prisma })).toEqual([]);
  });

  it.each([
    [{ isEmailVerified: undefined, emailVerified: winter }, true],
    [{ isEmailVerified: undefined, emailVerified: null }, false],
    [{ isEmailVerified: false }, false],
  ])(
    "of a user with %o, takes the address for verified: %s",
    async (fields, expected) => {
      await addUser(fields);
      await copy({ mongo, prisma });
      const user = await prisma.user.findFirstOrThrow();
      expect(user.emailVerified).toBe(expected);
    },
  );

  it("copies an entry of the largest size", async () => {
    const user = await addUser();
    const ciphertext = new Binary(randomBytes(MAX_CIPHERTEXT_BYTES));
    for (let i = 0; i < 3; i++) await addJournal(user, { ciphertext });

    expect(await findProblems({ mongo, prisma })).toEqual([]);
    await copy({ mongo, prisma });

    const copied = await prisma.journal.findMany();
    expect(copied).toHaveLength(3);
    for (const entry of copied) {
      expect(Buffer.from(ciphertext.buffer).equals(entry.ciphertext!)).toBe(
        true,
      );
    }
    expect(await compare({ mongo, prisma })).toEqual([]);
  });

  it("copies more entries than fit in one batch", async () => {
    const user = await addUser({ syncSeq: 2500 });
    const entries = Array.from({ length: 2500 }, (_, i) => ({
      _id: new ObjectId(),
      authorId: user._id,
      status: "ACTIVE",
      stampedStatus: "ACTIVE",
      version: 1,
      syncSeq: i + 1,
      contentId: randomUUID(),
      createdAt: winter,
      updatedAt: summer,
    }));
    await mongo.collection("Journal").insertMany(entries);

    await copy({ mongo, prisma });

    expect(await prisma.journal.count()).toBe(2500);
    expect(await compare({ mongo, prisma })).toEqual([]);
  });

  it("refuses a Postgres that has users", async () => {
    await addEverything();
    await copy({ mongo, prisma });
    await expect(copy({ mongo, prisma })).rejects.toThrow("isn't empty");
    expect(await countUsers()).toBe(1);
  });

  it("refuses a Postgres that the app has seeded", async () => {
    await addEverything();
    await prisma.prompt.create({
      data: { id: String(new ObjectId()), text: "A prompt" },
    });
    await expect(copy({ mongo, prisma })).rejects.toThrow("isn't empty");
    expect(await countUsers()).toBe(0);
  });

  it("leaves nothing behind when it fails, so it can be repeated", async () => {
    const user = await addUser();
    // findProblems would have stopped at it.
    const orphan = await addJournal({ _id: new ObjectId() });
    await expect(copy({ mongo, prisma })).rejects.toThrow();
    expect(await countUsers()).toBe(0);

    await mongo.collection("Journal").deleteOne({ _id: orphan._id });
    await copy({ mongo, prisma });
    expect((await prisma.user.findFirst())?.id).toBe(String(user._id));
  });
});

describe("findProblems", () => {
  it("finds nothing in good data", async () => {
    await addEverything();
    expect(await findProblems({ mongo, prisma })).toEqual([]);
  });

  it("stops before copying if an entry's user is gone, and names it", async () => {
    const entry = await addJournal({ _id: new ObjectId() });

    const lines: string[] = [];
    const ok = await migrate({
      mongo,
      prisma,
      log: (line) => lines.push(line),
    });

    expect(ok).toBe(false);
    expect(lines).toContainEqual(
      expect.stringContaining(`Journal ${entry._id}: its user is gone`),
    );
    expect(await prisma.journal.count()).toBe(0);
  });

  it("stops at an entry without a syncSeq", async () => {
    const user = await addUser();
    const entry = await addJournal(user, { syncSeq: null });
    expect(sorted(await findProblems({ mongo, prisma }))).toEqual([
      `Journal ${entry._id}: it isn't numbered`,
    ]);
  });

  it("stops at an entry that old code changed since it was numbered", async () => {
    const user = await addUser();
    const text = await addJournal(user, {
      stampedIv: new Binary(randomBytes(12)),
    });
    const status = await addJournal(user, { stampedStatus: "TRASHED" });
    expect(sorted(await findProblems({ mongo, prisma }))).toEqual(
      [text, status]
        .map(({ _id }) => `Journal ${_id}: it isn't numbered`)
        .sort(),
    );
  });

  it("names everything else that Postgres would refuse", async () => {
    const user = await addUser({ syncSeq: 10 });
    const noSalt = await addUser({
      salt: null,
      keyCheck: { ciphertext: new Binary([1]), iv: new Binary([2]) },
    });
    const session = await add("Session", {
      _id: new ObjectId(),
      userId: new ObjectId(),
      token: "a token",
      expiresAt: summer,
      createdAt: winter,
      updatedAt: summer,
    });
    const lateEntry = await addJournal(user, { syncSeq: 11 });
    const sameOne = await addJournal(user, { syncSeq: 5 });
    const sameOther = await addJournal(user, { syncSeq: 5 });
    const noIv = await addJournal(user, {
      syncSeq: 6,
      iv: null,
      stampedIv: null,
    });
    const noPrompt = await addJournal(user, {
      syncSeq: 7,
      promptId: new ObjectId(),
    });
    const oddStatus = await addJournal(user, {
      syncSeq: 8,
      status: "ARCHIVED",
    });
    const noTime = await addJournal(user, { syncSeq: 9, updatedAt: null });
    const nul = await addJournal(user, { syncSeq: 10, contentId: "a\0b" });
    const extra = await addJournal(user, { syncSeq: 1, mood: "good" });

    const found = sorted(await findProblems({ mongo, prisma }));
    const twice = found.filter((line) =>
      line.includes("the same authorId and syncSeq"),
    );
    expect(twice).toHaveLength(1);
    expect([sameOne, sameOther].map(({ _id }) => String(_id))).toContain(
      twice[0].split(" ")[1].slice(0, -1),
    );
    expect(found.filter((line) => line !== twice[0])).toEqual(
      [
        `User ${noSalt._id}: it has a keyCheck, but no salt`,
        `Session ${session._id}: its user is gone`,
        `Journal ${lateEntry._id}: its syncSeq is higher than its user's`,
        `Journal ${noIv._id}: it has only one of ciphertext and iv`,
        `Journal ${noPrompt._id}: its prompt is gone`,
        `Journal ${oddStatus._id}: its status isn't one that Postgres takes`,
        `Journal ${noTime._id}: its updatedAt isn't a time`,
        `Journal ${nul._id}: its contentId isn't text that Postgres takes`,
        `Journal ${extra._id}: it has a field that isn't copied: mood`,
      ].sort(),
    );
  });
});

describe("compare", () => {
  it("finds nothing to compare after a good copy", async () => {
    await addEverything();
    await copy({ mongo, prisma });
    expect(await compare({ mongo, prisma })).toEqual([]);
  });

  it("finds each kind of difference", async () => {
    const user = await addUser();
    const entries: Document[] = [];
    for (let i = 0; i < 8; i++) entries.push(await addJournal(user));
    await copy({ mongo, prisma });

    const [text, status, seq, time, missing, nulled] = entries;
    const change = (entry: Document, data: object) =>
      prisma.journal.update({ where: { id: String(entry._id) }, data });
    const oneByteOff = bytes(text.ciphertext).slice();
    oneByteOff[17] ^= 1;
    await change(text, { ciphertext: oneByteOff });
    await change(status, { status: "TRASHED" });
    await change(seq, { syncSeq: 100 });
    await change(time, { updatedAt: new Date(summer.getTime() + 1) });
    await change(nulled, { ciphertext: null, iv: null });
    await prisma.journal.delete({ where: { id: String(missing._id) } });
    const extraId = String(new ObjectId());
    await prisma.journal.create({
      data: {
        id: extraId,
        authorId: String(user._id),
        syncSeq: 101,
        contentId: "extra",
      },
    });

    expect(sorted(await compare({ mongo, prisma }))).toEqual(
      [
        `Journal ${text._id}: it differs in ciphertext`,
        `Journal ${status._id}: it differs in status`,
        `Journal ${seq._id}: it differs in syncSeq`,
        `Journal ${time._id}: it differs in updatedAt`,
        `Journal ${nulled._id}: it differs in ciphertext, iv`,
        `Journal ${missing._id}: it's only in MongoDB`,
        `Journal ${extraId}: it's only in Postgres`,
      ].sort(),
    );
  });
});

describe("migrate", () => {
  async function run() {
    const lines: string[] = [];
    const ok = await migrate({
      mongo,
      prisma,
      log: (line) => lines.push(line),
    });
    return { ok, output: lines.join("\n") };
  }

  it("copies and compares, and prints how many there are", async () => {
    await addEverything();
    // Not copied, because nothing uses them any more.
    await add("VerificationToken", { identifier: "someone@example.com" });

    const { ok, output } = await run();

    expect(ok).toBe(true);
    expect(await countUsers()).toBe(1);
    expect(output).toMatch(/Journal: 1/);
    expect(output).toMatch(/Not copied: VerificationToken \(1\)/);
  });

  it("prints no ciphertext, salt, token or email address", async () => {
    const { user, session, verification, journal } = await addEverything();
    const secrets = [
      user.email,
      session.token,
      verification.value,
      user.name,
      ...[user.salt, user.keyCheck.ciphertext, journal.ciphertext, journal.iv]
        .map((binary: Binary) => Buffer.from(binary.buffer))
        .flatMap((value) => [
          value.toString("hex"),
          value.toString("base64"),
          [...value].join(","),
          [...value].join(", "),
        ]),
    ];
    const expectNone = (output: string) => {
      expect(output).not.toBe("");
      for (const secret of secrets) expect(output).not.toContain(secret);
    };

    // When it finds problems, and when all goes well.
    const orphan = await addJournal({ _id: new ObjectId() });
    const refused = await run();
    expect(refused.ok).toBe(false);
    expectNone(refused.output);
    await mongo.collection("Journal").deleteOne({ _id: orphan._id });

    // When Postgres refuses something, its error can quote the row.
    await prisma.$executeRaw`
      ALTER TABLE "User" ADD CONSTRAINT refuse_all CHECK (false)`;
    const failed = await run();
    await prisma.$executeRaw`ALTER TABLE "User" DROP CONSTRAINT refuse_all`;
    expect(failed.ok).toBe(false);
    expect(failed.output).toContain("User");
    expectNone(failed.output);

    const copied = await run();
    expect(copied.ok).toBe(true);
    expectNone(copied.output);
  });
});
