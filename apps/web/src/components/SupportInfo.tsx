const linkStyle = "font-medium text-pen underline";

// Shown instead of a follow-up question when mayBeAtRisk() matches.
export function SupportMessage() {
  return (
    <div
      data-test="support-message"
      role="status"
      className="mb-3 space-y-2 rounded-page bg-paper-shade p-[18px] text-[15px] leading-[23px]"
    >
      <p>
        It sounds like this might be a really hard time. If you or someone else
        may be in danger, please contact someone you trust or your local
        emergency services now.
      </p>
      <SupportContacts />
      <p className="text-ink-muted">
        Your entry stays private. This message appears because of words found on
        your device, and nobody has been notified.
      </p>
    </div>
  );
}

export function SupportContacts() {
  return (
    <ul className="list-disc space-y-1 pl-5">
      <li>
        US: call or text{" "}
        <a className={linkStyle} href="tel:988">
          988
        </a>{" "}
        (Suicide &amp; Crisis Lifeline), at any time.
      </li>
      <li>
        Elsewhere: find a helpline in your country at{" "}
        <a
          className={linkStyle}
          href="https://findahelpline.com"
          target="_blank"
          rel="noreferrer"
        >
          findahelpline.com
        </a>
        .
      </li>
    </ul>
  );
}
