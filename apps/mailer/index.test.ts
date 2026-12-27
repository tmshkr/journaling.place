import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendPromptOfTheDay, sendWelcomeEmail } from "./index";
import { readUnsubscribeToken } from "./unsubscribeToken";

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn() }));
vi.mock("nodemailer", () => ({ createTransport: () => ({ sendMail }) }));

const prompt = { id: "abc123", text: `What's "home" to you & <yours>?` };

beforeEach(() => {
  vi.stubEnv("BETTER_AUTH_URL", "https://example.com");
  vi.stubEnv("EMAIL_SECRET", "test-email-secret");
  vi.stubEnv("EMAIL_SERVER", "smtp://localhost:1025");
  vi.spyOn(console, "log").mockImplementation(() => {});
  sendMail.mockResolvedValue({});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  sendMail.mockReset();
});

describe("dark mode", () => {
  // Email clients make text white there if it has no colour of its own, which
  // can't be read on the emails' light backgrounds.
  it("leaves no text without a colour", async () => {
    await sendPromptOfTheDay("reader@example.com", prompt);
    await sendWelcomeEmail("reader@example.com");
    await vi.waitFor(() => expect(sendMail).toHaveBeenCalledTimes(2));

    for (const [{ html }] of sendMail.mock.calls) {
      const textTags: string[] = html.match(/<(p|h\d)\b[^>]*>/g);
      const withoutColor = textTags.filter((tag) => !/[";]color:/.test(tag));
      expect(withoutColor).toEqual([]);
    }
  });
});

describe("sendPromptOfTheDay", () => {
  it("sends the prompt as HTML and as plain text", async () => {
    await sendPromptOfTheDay("reader@example.com", prompt);

    const message = sendMail.mock.calls[0][0];
    expect(message.to).toBe("reader@example.com");
    expect(message.subject).toBe(`[Daily Prompt] ${prompt.text}`);
    expect(message.html).toContain('href="https://example.com/prompt/abc123"');
    expect(message.html).toContain("&amp; &lt;yours&gt;?");
    expect(message.text).toContain(prompt.text);
    expect(message.text).toContain("https://example.com/prompt/abc123");
  });

  it("has a working unsubscribe link in its header and body", async () => {
    await sendPromptOfTheDay("reader@example.com", prompt);

    const { headers, text } = sendMail.mock.calls[0][0];
    const url = headers["List-Unsubscribe"].slice(1, -1);
    expect(text).toContain(url);
    expect(headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");

    const { searchParams } = new URL(url);
    expect(searchParams.get("topic")).toBe("prompt_of_the_day");
    await expect(
      readUnsubscribeToken(searchParams.get("token")!),
    ).resolves.toMatchObject({ email: "reader@example.com" });
  });

  it("fails when the email can't be sent", async () => {
    sendMail.mockRejectedValue(new Error("refused"));
    await expect(
      sendPromptOfTheDay("reader@example.com", prompt),
    ).rejects.toThrow("refused");
  });
});

describe("sendWelcomeEmail", () => {
  it("sends the welcome email", async () => {
    await sendWelcomeEmail("reader@example.com");
    await vi.waitFor(() => expect(sendMail).toHaveBeenCalled());

    const message = sendMail.mock.calls[0][0];
    expect(message.to).toBe("reader@example.com");
    expect(message.subject).toBe("Welcome to journaling.place!");
    expect(message.text).toContain("good luck on your journaling journey!");
  });

  it("doesn't fail when the email can't be sent", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    sendMail.mockRejectedValue(new Error("refused"));
    await sendWelcomeEmail("reader@example.com");
    await vi.waitFor(() => expect(logged).toHaveBeenCalled());
  });
});
