import { type ReactNode, useId } from "react";
import { clsx } from "clsx";
import dayjs from "src/lib/dayjs";

interface ReviewTextPanelProps {
  name: string;
  /** When the text was typed, in milliseconds. */
  typedAt: number;
  dataTest: string;
  /** Another panel has to be in view with this one, so it scrolls by itself. */
  isLow: boolean;
  /** A message above the texts takes some of the height that they have. */
  hasMessage: boolean;
  children: ReactNode;
}

/** One of the texts that the user chooses between, with its name and date. */
export function ReviewTextPanel({
  name,
  typedAt,
  dataTest,
  isLow,
  hasMessage,
  children,
}: ReviewTextPanelProps) {
  const headingId = useId();
  const date = dayjs(typedAt);
  // Short, so that it stays on one line on a phone.
  const format = date.isSame(dayjs(), "year")
    ? "MMM D, h:mm A"
    : "MMM D, YYYY h:mm A";
  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-1.5"
    >
      <h4 id={headingId} className="text-sm text-ink-muted">
        <span className="font-semibold text-ink">{name}</span>
        {" · "}
        {date.format(format)}
      </h4>
      <div
        role="group"
        aria-labelledby={headingId}
        // Scrolls by itself, also with the keyboard.
        tabIndex={0}
        data-test={dataTest}
        className={clsx(
          "flex-1 overflow-y-auto rounded-md border border-rule px-4 py-3 md:max-h-[45vh]",
          // At least two lines and a part of the next, which shows that there
          // is more.
          isLow &&
            (hasMessage
              ? "max-h-[max(90px,16vh)]"
              : "max-h-[max(116px,22vh)]")
        )}
      >
        {children}
      </div>
    </section>
  );
}
