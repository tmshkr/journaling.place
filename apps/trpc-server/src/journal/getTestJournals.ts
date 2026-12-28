import { withBytesJson } from "../bytes.ts";
import { authorizedProcedure } from "../index.ts";

// How many journals the client tries when checking a password.
export const TEST_JOURNAL_COUNT = 5;

// Returns journals to test the encryption key on the client. The password is
// accepted if any one of them decrypts.
//
// Uses the most recently updated journals: their ciphertext is the most
// likely to be encrypted with the user's current key. An older journal may
// still be encrypted with a key from before a password change, and a single
// corrupt or stale journal must not reject the correct password, so more than
// one is returned.
export const getTestJournals = authorizedProcedure.handler(async ({ context }) => {
  const { user, prisma } = context;

  const journals = await prisma.journal.findMany({
    where: {
      authorId: user.id,
      status: { in: ["ACTIVE", "TRASHED"] },
    },
    orderBy: { updatedAt: "desc" },
    take: TEST_JOURNAL_COUNT,
  });
  return journals.map(withBytesJson);
});
