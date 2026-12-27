// Sends the prompt of the day to everyone who subscribed to it, then exits.
// Kubernetes runs it once a day: see the CronJob in pulumi/app/stack.ts.
import { PrismaClient, NotificationTopic } from "@prisma/client";
import { appEnv } from "@repo/env";
import { sendPromptOfTheDay } from "./index";

// pm2 doesn't start this script, so it checks its own environment.
appEnv("prompt-of-the-day");

const prisma = new PrismaClient();

async function run() {
  const prompt = await getRandomPrompt();
  if (!prompt) throw new Error("There are no prompts to send");

  const users = await prisma.user.findMany({
    where: {
      emailNotifications: { has: NotificationTopic.prompt_of_the_day },
    },
  });

  let sent = 0;
  let failed = 0;
  for (const user of users) {
    if (!user.email) continue;
    try {
      await sendPromptOfTheDay(user.email, prompt);
      sent++;
    } catch (err) {
      // The others should still get theirs.
      console.error(`Unable to email user ${user.id}`, err);
      failed++;
    }
  }

  console.log(`Prompt of the day: ${sent} sent, ${failed} failed`);
  // Shows the run as failed in Kubernetes.
  if (failed > 0) process.exitCode = 1;
}

async function getRandomPrompt() {
  const count = await prisma.prompt.count();
  const [prompt] = await prisma.prompt.findMany({
    take: 1,
    select: { id: true, text: true },
    skip: Math.floor(Math.random() * count),
  });
  return prompt;
}

run()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
