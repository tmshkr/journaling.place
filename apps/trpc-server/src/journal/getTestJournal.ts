import { authorizedProcedure } from "..";

// Returns a journal to test the encryption key on the client.
//
// Uses the most recently updated journal: its ciphertext is the one most
// likely to be encrypted with the user's current key. An older journal may
// still be encrypted with a key from before a password change, and testing
// against it would reject the correct password.
export const getTestJournal = authorizedProcedure.query(async ({ ctx }) => {
  const { user, prisma } = ctx;

  return prisma.journal.findFirst({
    where: {
      authorId: user.id,
      status: { in: ["ACTIVE", "TRASHED"] },
    },
    orderBy: { updatedAt: "desc" },
  });
});
