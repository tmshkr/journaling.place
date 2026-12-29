import type { ReactNode } from "react";
import { ClosedNotebook } from "./ClosedNotebook";

interface SignInCardProps {
  title: string;
  children: ReactNode;
}

/** The label of the closed notebook, for a page without a signed-in user. */
export function SignInCard({ title, children }: SignInCardProps) {
  return (
    <main>
      <ClosedNotebook>
        <h1 className="mb-[22px] font-print text-[32px] leading-[34px]">
          {title}
        </h1>
        {children}
      </ClosedNotebook>
    </main>
  );
}
