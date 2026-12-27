import type { ReactNode } from "react";

// The cover of the notebook before it's opened: signing in, and loading. Its
// children are written on the label.
export function ClosedNotebook({ children }: { children?: ReactNode }) {
  return (
    <div className="grid min-h-screen place-items-center bg-desk md:px-4 md:py-12">
      <div className="closed-notebook relative min-h-screen w-full pb-10 pl-[50px] pr-[58px] pt-[190px] md:min-h-[690px] md:max-w-[500px] md:pl-[60px] md:pr-20 md:pt-[150px]">
        <div
          className="spine absolute inset-y-0 left-[26px]"
          aria-hidden="true"
        />
        <div
          className="band absolute inset-y-0 right-[22px] md:right-[34px]"
          aria-hidden="true"
        />
        {children && (
          <div className="notebook-label px-[26px] pb-7 pt-[30px]">
            {children}
          </div>
        )}
      </div>
    </div>
  );
}
