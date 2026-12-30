import { setEmailNotification } from "common/setEmailNotification";
import createError from "http-errors";
import { readUnsubscribeToken } from "mailer/unsubscribeToken";
import type { NextApiRequest, NextApiResponse } from "next";
import { createRouter } from "next-connect";
import { z } from "zod";
import path from "path";
import pug from "pug";
import { prisma } from "src/lib/prisma";

const router = createRouter<NextApiRequest, NextApiResponse>();
router.get(handleGet).post(handlePost);

async function handleToken(token: string) {
  if (!token) {
    throw createError.BadRequest("No token provided");
  }

  try {
    return z
      .object({ email: z.string().email() })
      .parse(await readUnsubscribeToken(token));
  } catch (err) {
    throw createError.BadRequest("Token is not valid");
  }
}

const topicMeta = {
  prompt_of_the_day: {
    key: "prompt_of_the_day",
    title: "Prompt of the Day",
  },
};

async function handleGet(req: NextApiRequest, res: NextApiResponse) {
  const topic = topicMeta[req.query.topic as string];
  if (!topic) throw createError.BadRequest("Invalid topic");

  const { email } = await handleToken(req.query.token as string);

  const user = await prisma.user.findUnique({
    where: { email },
    select: { emailNotifications: true },
  });

  if (!user) throw createError.NotFound("User not found");

  if (user.emailNotifications.includes(topic.key)) {
    return res.send(
      pug.renderFile(
        path.resolve(process.cwd(), "src/pages/api/email/unsubscribe.pug"),
        {
          email,
          title: topic.title,
        }
      )
    );
  } else {
    return res.send(
      pug.renderFile(
        path.resolve(
          process.cwd(),
          "src/pages/api/email/already-unsubscribed.pug"
        ),
        {
          email,
          title: topic.title,
        }
      )
    );
  }
}

async function handlePost(req: NextApiRequest, res: NextApiResponse) {
  const topic = topicMeta[req.query.topic as string];
  if (!topic) throw createError.BadRequest("Invalid topic");
  const { email } = await handleToken(req.query.token as string);

  const subscribe = !!req.body.resubscribe;
  const isUser = await setEmailNotification({
    prisma,
    user: { email },
    topic: topic.key,
    subscribe,
  });
  if (!isUser) throw createError.NotFound("User not found");

  if (subscribe) {
    return res.send(
      pug.renderFile(
        path.resolve(process.cwd(), "src/pages/api/email/resubscribed.pug"),
        { email, title: topic.title }
      )
    );
  } else {
    return res.send(
      pug.renderFile(
        path.resolve(process.cwd(), "src/pages/api/email/unsubscribed.pug"),
        { email, title: topic.title }
      )
    );
  }
}

export default router.handler({
  onError: (err: any, req, res) => {
    console.error(err);
    if (err.status && err.message) {
      res.status(err.status).end(err.message);
    } else {
      res.status(500).end("Something broke!");
    }
  },
  onNoMatch: (req, res) => {
    res.status(404).end("Page is not found");
  },
});
