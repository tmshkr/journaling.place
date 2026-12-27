import type { CSSProperties, ReactNode } from "react";
import {
  Body,
  Container,
  Head,
  Html,
  Img,
  Link,
  Preview,
  Section,
  Text,
} from "react-email";

/**
 * Set on all text. In dark mode, email clients make text without a colour white,
 * which can't be read on the light backgrounds here.
 */
export const textColor = "#000";

/** Overrides the smaller size that React Email gives `Text`. */
export const paragraph: CSSProperties = {
  color: textColor,
  fontSize: "16px",
  lineHeight: "normal",
  margin: "16px 0",
};

/** Puts back the underline that React Email removes from `Link`. */
export const textLink: CSSProperties = { textDecoration: "underline" };

type LayoutProps = {
  /** What inboxes show after the subject. */
  preview: string;
  align?: "left" | "center";
  children: ReactNode;
};

/** The logo, a white card with the email's content, and how to reach us. */
export function Layout({ preview, align = "left", children }: LayoutProps) {
  return (
    <Html lang="en">
      <Head />
      <Preview>{preview}</Preview>
      <Body style={{ margin: 0, fontFamily: "sans-serif" }}>
        <Section style={{ backgroundColor: "#eee", paddingBottom: "36px" }}>
          <Link href="https://journaling.place">
            <Img
              src="https://cdn.journaling.place/jp-logo-b.png"
              alt="journaling.place"
              style={{ width: "100%", maxWidth: "360px", margin: "0 auto" }}
            />
          </Link>
          <Container
            style={{
              backgroundColor: "#fff",
              marginBottom: "24px",
              maxWidth: "396px",
              padding: "18px",
              textAlign: align,
            }}
          >
            {children}
          </Container>
          <Text style={{ ...paragraph, textAlign: "center" }}>
            Have any questions or feedback?
            <br />
            Just reply to this email.
          </Text>
        </Section>
      </Body>
    </Html>
  );
}
