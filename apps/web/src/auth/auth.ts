import { betterAuth } from "better-auth";
import { customSession, magicLink } from "better-auth/plugins";
import { sharedAuthOptions } from "common/auth/options";
import { sendWelcomeEmail } from "mailer";
import { prisma } from "src/lib/prisma";
import { magicLinkStorage, refuseOtherAccount } from "./otherAccount";
import { rateLimit } from "./rateLimit";
import { sendMagicLink } from "./sendMagicLink";
import { toSessionUser } from "./toSessionUser";

const DAY = 24 * 60 * 60;

// The settings the API server needs too are in sharedAuthOptions.
const sharedOptions = sharedAuthOptions(prisma);

export const auth = betterAuth({
  ...sharedOptions,
  rateLimit,
  advanced: {
    ...sharedOptions.advanced,
    ipAddress: {
      // Behind the Cloudflare Tunnel, X-Forwarded-For is the tunnel's own
      // address, so all users would share one rate limit.
      ipAddressHeaders: ["cf-connecting-ip", "x-forwarded-for"],
    },
  },
  hooks: { before: refuseOtherAccount },
  databaseHooks: {
    user: {
      create: {
        after: async (user) => {
          await sendWelcomeEmail(user.email);
        },
      },
    },
  },
  plugins: [
    magicLink({
      sendMagicLink,
      expiresIn: DAY,
      ...magicLinkStorage,
      rateLimit: { window: 60, max: 20 },
    }),
    // Adds the fields Better Auth doesn't know about. They are read from the
    // database every time, so a new salt shows up right away.
    customSession(async ({ session }) => {
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: session.userId },
      });
      return { session, user: toSessionUser(user) };
    }),
  ],
});
