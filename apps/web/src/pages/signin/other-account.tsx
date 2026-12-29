import type { GetServerSideProps } from "next";
import Link from "next/link";
import { useRouter } from "next/router";
import { useEffect } from "react";
import { findLinkEmail } from "src/auth/otherAccount";
import { LogoutButton } from "src/components/LogoutButton";
import { SignInCard } from "src/components/SignInCard";
import { useSession } from "src/services/authClient";

interface OtherAccountProps {
  /** Whom the link signs in. Null if it's no longer valid. */
  linkEmail: string | null;
}

/**
 * Where a sign-in link leads that was refused because someone else is signed in
 * (src/auth/otherAccount.ts). The session or the link can have ended since,
 * such as when the page is loaded again.
 */
export default function OtherAccountPage({ linkEmail }: OtherAccountProps) {
  const router = useRouter();
  const { user, status } = useSession();
  const isSignedIn = status === "authenticated";
  const isSameAccount =
    isSignedIn && user!.email.toLowerCase() === linkEmail?.toLowerCase();

  useEffect(() => {
    if (isSameAccount) router.replace("/");
  }, [isSameAccount]);

  if (status === "loading" || isSameAccount) return null;

  if (!isSignedIn) {
    return (
      <SignInCard title="You're not signed in any more">
        <div
          data-test="other-account"
          className="space-y-3 text-[15px] leading-6 [overflow-wrap:anywhere]"
        >
          <p>
            {linkEmail
              ? `To sign in as ${linkEmail}, open the link in your email again.`
              : "This sign-in link is no longer valid. It may have expired or already been used."}
          </p>
          <p>
            <Link href="/signin" className="font-medium text-pen underline">
              Get a new link
            </Link>
          </p>
        </div>
      </SignInCard>
    );
  }

  return (
    <section
      data-test="other-account"
      className="max-w-[560px] px-[22px] pb-24 pt-6 md:pl-10 md:pr-6 md:pt-[34px]"
    >
      <h2 className="mb-3.5 font-print text-[28px] leading-8">
        Another account is signed in
      </h2>
      <div className="mb-6 space-y-3 text-[15px] leading-6 [overflow-wrap:anywhere]">
        {linkEmail ? (
          <>
            <p>
              You&apos;re signed in as {user!.email}. Log out to sign in as{" "}
              {linkEmail}.
            </p>
            <p>After that, open the link in your email again.</p>
          </>
        ) : (
          <>
            <p>You&apos;re signed in as {user!.email}.</p>
            <p>
              This sign-in link is no longer valid. It may have expired or
              already been used. To sign in with another account, log out and
              get a new link.
            </p>
          </>
        )}
      </div>
      <div className="flex flex-wrap gap-2.5">
        {/* Beside the sidebar on a narrow screen, this ends just before the
            middle, where "Log out anyway" can be in LogoutWarning. */}
        <LogoutButton className="btn-primary max-w-[120px] [overflow-wrap:anywhere]" />
        <Link href="/journal" className="btn-secondary">
          Back to my journal
        </Link>
      </div>
    </section>
  );
}

// Or the dialog would hide what this page says, and logging out needs no key.
OtherAccountPage.hidesPasswordDialogs = true;

export const getServerSideProps: GetServerSideProps<
  OtherAccountProps
> = async ({ query, res }) => {
  // This page's address has the token of a link that still works. Without this,
  // every request that the page makes would send it along, for proxies to log.
  res.setHeader("Referrer-Policy", "strict-origin");
  const { token } = query;
  if (typeof token !== "string") return { props: { linkEmail: null } };
  // Next.js loads pages during the build, which has no settings for the database.
  const { auth } = await import("src/auth/auth");
  const { internalAdapter } = await auth.$context;
  return {
    props: { linkEmail: await findLinkEmail({ token, internalAdapter }) },
  };
};
