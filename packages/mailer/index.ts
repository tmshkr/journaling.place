import Email from "email-templates";
import { env } from "@repo/env";
import { resolve } from "path";
import { createTransport } from "nodemailer";
import { createUnsubscribeToken } from "./unsubscribeToken";

// Read when an email is sent, so that importing this needs no environment.
const getTransport = () => createTransport(env.EMAIL_SERVER);
const getDir = (name: string) =>
  resolve(env.ROOT_DIR, "packages", "mailer", name);

export async function sendWelcomeEmail(emailTo: string) {
  const email = new Email({
    message: {
      from: "Journaling Place <hi@journaling.place>",
    },
    send: true,
    transport: getTransport(),
    preview: {
      openSimulator: false,
    },
    views: { root: getDir("emails") },
    juice: true,
    juiceSettings: {
      tableElements: ["TABLE"],
    },
    juiceResources: {
      applyStyleTags: true,
      webResources: {
        relativeTo: getDir("assets"),
      },
    },
  });

  email
    .send({
      template: "welcome",
      message: {
        to: emailTo,
      },
    })
    .then(({ response, envelope, messageId }) => {
      console.log({ response, envelope, messageId });
    })
    .catch(console.error);
}

// Fails if the email can't be sent.
export async function sendPromptOfTheDay(emailTo: string, prompt) {
  const token = await createUnsubscribeToken(emailTo);

  const email = new Email({
    message: {
      from: "Journaling Place <hi@journaling.place>",
      headers: {
        "List-Unsubscribe": `<${env.BETTER_AUTH_URL}/api/email/unsubscribe?topic=prompt_of_the_day&token=${token}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    },
    send: true,
    transport: getTransport(),
    preview: {
      openSimulator: false,
    },
    views: { root: getDir("emails") },
    juice: true,
    juiceSettings: {
      tableElements: ["TABLE"],
    },
    juiceResources: {
      applyStyleTags: true,
      webResources: {
        relativeTo: getDir("assets"),
      },
    },
  });

  const { response, envelope, messageId } = await email.send({
    template: "potd",
    message: {
      to: emailTo,
    },
    locals: {
      prompt,
      token,
      url: env.BETTER_AUTH_URL,
    },
  });
  console.log({ response, envelope, messageId });
}
