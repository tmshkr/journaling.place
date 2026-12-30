import { NotificationTopic } from "common/prisma/generated/client.ts";
import { setEmailNotification } from "common/setEmailNotification.ts";
import { z } from "zod";
import { authorizedProcedure } from "../index.ts";

/** Subscribes the user to a topic, or unsubscribes them. */
export const updateNotifications = authorizedProcedure
  .input(
    z.object({
      field: z.enum(["emailNotifications"]),
      topic: z.nativeEnum(NotificationTopic),
      subscribe: z.boolean(),
    })
  )
  .handler(async ({ context, input }) => {
    const { user, prisma } = context;
    const { topic, subscribe } = input;

    await setEmailNotification({
      prisma,
      user: { id: user.id },
      topic,
      subscribe,
    });
    return "OK";
  });
