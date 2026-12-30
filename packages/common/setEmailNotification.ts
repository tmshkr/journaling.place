import {
  type NotificationTopic,
  Prisma,
  type PrismaClient,
} from "./prisma/generated/client.ts";

/**
 * Subscribes a user to the emails about a topic, or unsubscribes them.
 *
 * @returns Whether there is such a user.
 */
export async function setEmailNotification({
  prisma,
  user,
  topic,
  subscribe,
}: {
  prisma: PrismaClient;
  user: { id: string } | { email: string };
  topic: NotificationTopic;
  subscribe: boolean;
}): Promise<boolean> {
  const isTheirs =
    "id" in user
      ? Prisma.sql`id = ${user.id}`
      : Prisma.sql`email = ${user.email}`;
  const value = Prisma.sql`${topic}::"NotificationTopic"`;
  // One statement, so that a change made at the same time isn't lost. Removed
  // first, so that a topic isn't added twice.
  const others = Prisma.sql`array_remove("emailNotifications", ${value})`;
  const topics = subscribe
    ? Prisma.sql`array_append(${others}, ${value})`
    : others;
  const count = await prisma.$executeRaw`
    UPDATE "User" SET "emailNotifications" = ${topics} WHERE ${isTheirs}`;
  return count > 0;
}
