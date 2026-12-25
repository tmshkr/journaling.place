import { useEffect, useState } from "react";
import { useRouter } from "next/router";
import { useForm } from "react-hook-form";
import { authClient, useSession } from "src/services/authClient";

export default function SignInPage() {
  const router = useRouter();
  const { user } = useSession();
  const [sentTo, setSentTo] = useState("");
  // Anything typed or sent before the page is interactive would be lost.
  const [isInteractive, setIsInteractive] = useState(false);
  const { register, handleSubmit, formState, setError } = useForm({
    defaultValues: { email: "" },
  });
  const { errors, isSubmitting } = formState;

  // Where the user was when they chose to sign in. The server only accepts
  // paths on this site.
  const { callbackURL = "/", error: linkError } = router.query as {
    callbackURL?: string;
    error?: string;
  };

  useEffect(() => {
    setIsInteractive(true);
  }, []);

  useEffect(() => {
    if (user) router.replace("/");
  }, [user]);

  const onSubmit = async ({ email }: { email: string }) => {
    const { error } = await authClient.signIn.magicLink({
      email: email.trim().toLowerCase(),
      callbackURL,
      errorCallbackURL: "/signin",
    });
    if (error) {
      setError("email", {
        message:
          error.status === 429
            ? "Too many attempts. Please wait a minute and try again."
            : "The sign-in link could not be sent. Please try again.",
      });
      return;
    }
    setSentTo(email);
  };

  if (user) return null;

  if (sentTo) {
    return (
      <SignInCard title="Check your email">
        <p data-test="sign-in-sent" className="text-sm text-gray-700">
          A sign-in link has been sent to {sentTo}.
        </p>
      </SignInCard>
    );
  }

  const errorMessage =
    errors.email?.message ||
    (linkError &&
      "This sign-in link is no longer valid. It may have expired or already been used. Enter your email to get a new one.");

  return (
    <SignInCard title="Sign in to journaling.place">
      <form onSubmit={handleSubmit(onSubmit)}>
        {errorMessage && (
          <p
            role="alert"
            data-test="sign-in-error"
            className="mb-4 text-sm text-red-500"
          >
            {errorMessage}
          </p>
        )}
        <label
          htmlFor="email"
          className="block text-left text-sm font-medium text-gray-700"
        >
          Email
        </label>
        <input
          id="email"
          type="email"
          autoComplete="email"
          placeholder="email@example.com"
          disabled={!isInteractive}
          {...register("email", { required: "You must provide your email." })}
          className="mt-1 mb-5 block w-full rounded-md border-gray-300 focus:border-indigo-500 focus:ring-indigo-500 sm:text-sm"
        />
        <button
          type="submit"
          disabled={!isInteractive || isSubmitting}
          className="btn-primary w-full justify-center"
        >
          Sign in with Email
        </button>
      </form>
    </SignInCard>
  );
}

function SignInCard({ title, children }) {
  return (
    <main className="mx-auto max-w-sm px-6 pt-[21vh] text-center">
      <h1 className="font-print mb-6 text-2xl text-gray-900">{title}</h1>
      {children}
    </main>
  );
}
