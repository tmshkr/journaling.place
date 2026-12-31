import { ORPCError } from "@orpc/server";
import { Prisma } from "common/prisma/generated/client.ts";
import { changePasswordSchema } from "common/sync/schemas.ts";
import { fromBase64 } from "../bytes.ts";
import { sessionProcedure } from "../index.ts";
import { toKeyCheckColumns } from "./keyCheck.ts";
import { userWrite, type UserTransaction } from "./userWrite.ts";

/**
 * In ms. The largest journal that the web app can send takes at most a third of
 * it, which a test checks.
 */
export const CHANGE_TIMEOUT_MS = 120_000;

/** The most entries, and bytes of ciphertext, to write in one statement. */
const BATCH = { entries: 500, bytes: 16 * 1024 * 1024 };

/** An entry's text, encrypted again, and its new number. */
interface NewText {
  id: string;
  ciphertext: Uint8Array<ArrayBuffer>;
  iv: Uint8Array<ArrayBuffer>;
  syncSeq: number;
}

/**
 * Replaces the user's salt, the check of their key and the text of every entry,
 * encrypted with the new key, in one transaction. Each entry keeps its
 * contentId, because its text is the same. Returns the checkpoint that includes
 * the new versions.
 */
export const changePassword = sessionProcedure
  .input(changePasswordSchema)
  .handler(async ({ context, input }) => {
    const { user, prisma } = context;
    const { salt, newSalt, keyCheck, checkpoint, entries } = input;
    // The bytes, because more than one base64 text can stand for the same ones.
    const newSaltBytes = fromBase64(newSalt);
    if (Buffer.from(salt, "base64").equals(newSaltBytes)) {
      throw new ORPCError("BAD_REQUEST", {
        message: "The new salt is the old one",
      });
    }

    return userWrite({
      prisma,
      userId: user.id,
      salt,
      timeout: CHANGE_TIMEOUT_MS,
      write: async ({ tx, user, nextSeq }) => {
        await checkUpToDate({ tx, user, checkpoint });
        await checkComplete({ tx, user, ids: entries.map(({ id }) => id) });

        await tx.user.update({
          where: { id: user.id },
          data: { salt: newSaltBytes, ...toKeyCheckColumns(keyCheck) },
          select: { id: true },
        });

        let latest = user.syncSeq;
        const texts = entries.map(({ id, ciphertext, iv }) => {
          latest = nextSeq();
          return {
            id,
            ciphertext: fromBase64(ciphertext),
            iv: fromBase64(iv),
            syncSeq: latest,
          };
        });
        for (const batch of inBatches(texts)) await writeTexts(tx, batch);

        return { checkpoint: latest };
      },
    });
  });

/** The device can't have encrypted a version again that it doesn't have. */
async function checkUpToDate({
  tx,
  user,
  checkpoint,
}: Pick<UserTransaction, "tx" | "user"> & { checkpoint: number }) {
  // A checkpoint past the user's last number is from before the database was
  // restored, so the device's entries may not be these.
  const isCurrent =
    checkpoint <= user.syncSeq &&
    !(await tx.journal.findFirst({
      where: { authorId: user.id, syncSeq: { gt: checkpoint } },
      select: { id: true },
    }));
  if (!isCurrent) {
    throw new ORPCError("CONFLICT", { data: { reason: "OUT_OF_DATE" } });
  }
}

/**
 * An entry left out would stay encrypted with the old key, and nothing could
 * decrypt it once the salt is replaced.
 */
async function checkComplete({
  tx,
  user,
  ids,
}: Pick<UserTransaction, "tx" | "user"> & { ids: string[] }) {
  const undeleted = {
    authorId: user.id,
    status: { not: "DELETED" },
  } satisfies Prisma.JournalWhereInput;
  const select = { id: true };
  // Compared here, because a query can't take the ids of a very large journal.
  const allowed = await tx.journal.findMany({ where: undeleted, select });
  const needed = await tx.journal.findMany({
    where: { ...undeleted, ciphertext: { not: null } },
    select,
  });
  const allowedIds = new Set(allowed.map(({ id }) => id));
  const given = new Set(ids);

  const isComplete =
    given.size === ids.length &&
    ids.every((id) => allowedIds.has(id)) &&
    needed.every(({ id }) => given.has(id));
  if (!isComplete) {
    throw new ORPCError("BAD_REQUEST", {
      message: "Every entry that has text is needed, each once",
    });
  }
}

function* inBatches(texts: NewText[]) {
  let batch: NewText[] = [];
  let bytes = 0;
  for (const text of texts) {
    const isFull =
      batch.length === BATCH.entries ||
      bytes + text.ciphertext.length > BATCH.bytes;
    if (batch.length && isFull) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(text);
    bytes += text.ciphertext.length;
  }
  if (batch.length) yield batch;
}

async function writeTexts(tx: Prisma.TransactionClient, texts: NewText[]) {
  const rows = texts.map(
    ({ id, ciphertext, iv, syncSeq }) =>
      Prisma.sql`(${id}::text, ${ciphertext}::bytea, ${iv}::bytea, ${syncSeq}::int)`,
  );
  await tx.$executeRaw`
    UPDATE "Journal" SET
      ciphertext = new_text.ciphertext,
      iv = new_text.iv,
      "syncSeq" = new_text."syncSeq",
      version = version + 1
    FROM (VALUES ${Prisma.join(rows)})
      AS new_text (id, ciphertext, iv, "syncSeq")
    WHERE "Journal".id = new_text.id`;
}
