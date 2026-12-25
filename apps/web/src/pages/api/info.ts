import { env } from "@repo/env";
import type { NextApiRequest, NextApiResponse } from "next";

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  res.status(200).json({
    version: env.VERSION_LABEL || null,
    followUpQuestions: env.FOLLOW_UP_QUESTIONS,
  });
}
