import { ObjectId } from "mongodb";
import { NotificationTopic } from "common/prisma/generated/client.ts";
import { z } from "zod";
import { authorizedProcedure } from "../index.ts";
import type { UserDocument } from "../sync/documents.ts";

export const updateNotifications = authorizedProcedure
  .input(
    z.object({
      field: z.enum(["emailNotifications"]),
      topic: z.enum(Object.keys(NotificationTopic) as any),
      subscribe: z.boolean(),
    })
  )
  .handler(async ({ context, input }) => {
    const { user, mongoClient } = context;
    const { field, topic, subscribe } = input;

    const result = await mongoClient
      .db()
      .collection<UserDocument>("User")
      .updateOne(
        {
          _id: new ObjectId(user.id),
        },
        subscribe
          ? { $addToSet: { [field]: topic } }
          : { $pull: { [field]: topic } }
      );

    return result;
  });
