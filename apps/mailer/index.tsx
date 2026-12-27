import type { ReactElement } from "react";
import { env } from "@repo/env";
import { createTransport } from "nodemailer";
import { render, toPlainText } from "react-email";
import PromptOfTheDayEmail from "./emails/prompt-of-the-day";
import WelcomeEmail from "./emails/welcome";
import { createUnsubscribeToken } from "./unsubscribeToken";

type Message = {
  to: string;
  subject: string;
  body: ReactElement;
  headers?: Record<string, string>;
};

// By default, headings are put in capitals.
const plainTextOptions = {
  selectors: [{ selector: "h2", options: { uppercase: false } }],
};

async function send({ body, ...message }: Message) {
  const html = await render(body);
  // Read when an email is sent, so that importing this needs no environment.
  const transport = createTransport(env.EMAIL_SERVER);
  const { response, envelope, messageId } = await transport.sendMail({
    from: "Journaling Place <hi@journaling.place>",
    ...message,
    html,
    text: toPlainText(html, plainTextOptions),
  });
  console.log({ response, envelope, messageId });
}

/** Doesn't wait for the email or fail with it, so neither holds up a sign-up. */
export async function sendWelcomeEmail(emailTo: string) {
  send({
    to: emailTo,
    subject: "Welcome to journaling.place!",
    body: <WelcomeEmail />,
  }).catch(console.error);
}

type Prompt = { id: string; text: string };

/** Fails if the email can't be sent. */
export async function sendPromptOfTheDay(emailTo: string, prompt: Prompt) {
  const token = await createUnsubscribeToken(emailTo);
  const unsubscribeUrl = `${env.BETTER_AUTH_URL}/api/email/unsubscribe?topic=prompt_of_the_day&token=${token}`;

  await send({
    to: emailTo,
    subject: `[Daily Prompt] ${prompt.text}`,
    headers: {
      "List-Unsubscribe": `<${unsubscribeUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
    body: (
      <PromptOfTheDayEmail
        promptText={prompt.text}
        entryUrl={`${env.BETTER_AUTH_URL}/prompt/${prompt.id}`}
        unsubscribeUrl={unsubscribeUrl}
      />
    ),
  });
}
