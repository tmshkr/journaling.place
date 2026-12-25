import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { customSession, magicLink } from "better-auth/plugins";
import { sendWelcomeEmail } from "mailer";
import { prisma } from "src/lib/prisma";
import { SessionUser } from "src/types";
import { sendMagicLink } from "./sendMagicLink";

const DAY = 24 * 60 * 60;

// https://www.better-auth.com/docs/reference/options
// The secret and URL come from BETTER_AUTH_SECRET and BETTER_AUTH_URL.
export const auth = betterAuth({
  database: prismaAdapter(prisma, { provider: "mongodb" }),
  user: {
    // User.emailVerified holds NextAuth's dates, not a boolean.
    fields: { emailVerified: "isEmailVerified" },
  },
  session: {
    expiresIn: 30 * DAY,
  },
  advanced: {
    // MongoDB creates the ids, as ObjectIds.
    database: { generateId: false },
    ipAddress: {
      // Behind the Cloudflare Tunnel, X-Forwarded-For is the tunnel's own
      // address, so all users would share one rate limit.
      ipAddressHeaders: ["cf-connecting-ip", "x-forwarded-for"],
    },
  },
  rateLimit: {
    // The tRPC server also calls this, once per connection.
    customRules: { "/get-session": false },
  },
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
      storeToken: "hashed",
      rateLimit: { window: 60, max: 20 },
    }),
    // Adds the fields Better Auth doesn't know about. They are read from the
    // database every time, so a new salt shows up right away.
    customSession(async ({ session }) => {
      const { salt, ...user } = await prisma.user.findUniqueOrThrow({
        where: { id: session.userId },
      });
      const sessionUser: SessionUser = {
        ...user,
        salt: salt && { type: "Buffer", data: Array.from(salt) },
      };
      return { session, user: sessionUser };
    }),
  ],
});
