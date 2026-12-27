import { Button, Heading, Hr, Link, Text } from "react-email";
import { Layout, paragraph, textColor, textLink } from "./_components/Layout";

type PromptOfTheDayEmailProps = {
  promptText: string;
  /** Where to write an entry about the prompt. */
  entryUrl: string;
  unsubscribeUrl: string;
};

export default function PromptOfTheDayEmail({
  promptText,
  entryUrl,
  unsubscribeUrl,
}: PromptOfTheDayEmailProps) {
  return (
    <Layout preview={promptText} align="center">
      <Text style={paragraph}>Here's your Prompt of the Day:</Text>
      <Heading as="h2" style={{ color: textColor }}>
        {promptText}
      </Heading>
      <Button
        href={entryUrl}
        style={{
          backgroundColor: "#5142e0",
          borderRadius: "8px",
          color: "#fff",
          margin: "16px 0 32px",
          padding: "10px 20px",
        }}
      >
        Create New Entry
      </Button>
      <Hr />
      <Text style={paragraph}>
        <Link href={unsubscribeUrl} style={textLink}>
          Unsubscribe
        </Link>
      </Text>
    </Layout>
  );
}

// What the preview (`pnpm run dev`) shows.
PromptOfTheDayEmail.PreviewProps = {
  promptText: "What's something you're looking forward to?",
  entryUrl: "https://journaling.place/prompt/example",
  unsubscribeUrl: "https://journaling.place/api/email/unsubscribe",
} satisfies PromptOfTheDayEmailProps;
