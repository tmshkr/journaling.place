import "src/styles/globals.css";
import "src/styles/notebook.scss";
import "src/styles/entry.scss";
import type { AppProps } from "next/app";
import { useEffect } from "react";
import { getSessionUser, useSession } from "src/services/authClient";
import { useRouter } from "next/router";
import { getJournalCache } from "src/services/journal";
import { Provider as ReduxProvider } from "react-redux";

import { DefaultSeo } from "next-seo";

import SEO from "../../next-seo.config";

import { QueryClient, QueryClientProvider } from "react-query";

import store from "src/store";
import { useAppDispatch, useAppSelector } from "src/store";
import { setLoading } from "src/store/loading";
import { selectLogout } from "src/store/logout";
import { AppShell } from "src/components/AppShell";
import { ClosedNotebook } from "src/components/ClosedNotebook";
import { LoadingScreen } from "src/components/LoadingScreen";
import { finishLogout } from "src/services/auth";
import {
  hidePasswordPrompt,
  keepForUnsavedText,
  setKey,
} from "src/services/crypto";
import { checkForLogout, watchLogouts } from "src/services/logoutTabs";
import { watchTheme } from "src/services/theme";
import { getPathRoot } from "src/utils/path";

import { Modal } from "src/components/modals/ModalWrapper";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // "journal" is the only query. Its data is replaced whenever the entries
      // change (services/journal.ts), so fetching it returns what there is.
      queryFn: () => getJournalCache(),
      // Comparing every entry with the version before would only cost time.
      structuralSharing: false,
    },
  },
});

function App({ Component, pageProps: { ...pageProps } }: AppProps) {
  useEffect(() => watchTheme(), []);
  useEffect(() => watchLogouts(), []);

  return (
    <>
      <DefaultSeo {...SEO} />
      <QueryClientProvider client={queryClient}>
        <ReduxProvider store={store}>
          <PageAuth {...{ Component, pageProps }} />
        </ReduxProvider>
      </QueryClientProvider>
    </>
  );
}

export default App;

function PageAuth({ Component, pageProps }) {
  const { user, status } = useSession();
  const dispatch = useAppDispatch();
  const router = useRouter();

  const { arePagesHidden } = useAppSelector(selectLogout);

  const handleSession = async () => {
    switch (status) {
      case "authenticated":
        dispatch(setLoading({ user: false }));
        await finishLogout();
        // It may have found out that nobody is.
        if (getSessionUser()) await setKey();
        break;
      case "unauthenticated":
        dispatch(setLoading({ user: false }));
        if (Component.auth) {
          router.push("/");
        }
        await finishLogout();
        break;
      case "expired":
        hidePasswordPrompt();
        await checkForLogout();
        break;
      case "replaced":
        await keepForUnsavedText();
        break;
      default:
        break;
    }
  };

  useEffect(() => {
    handleSession().catch((error) =>
      console.error("Unable to follow the session", error?.name)
    );
    // Also if another account has signed in, perhaps in another tab.
  }, [status, user?.id]);

  if (arePagesHidden) {
    return (
      <ClosedNotebook>
        <h1 className="font-print text-[32px] leading-[34px]">
          Logging out...
        </h1>
      </ClosedNotebook>
    );
  }

  // The sign-in pages are also for a user whose session has expired.
  const isSigningInAgain =
    status === "expired" && getPathRoot(router.pathname) === "/signin";
  if (user && !isSigningInAgain) {
    return (
      <>
        <LoadingScreen />
        {/* Nothing of one account stays on the page of another. */}
        <AppShell key={user.id}>
          <Component {...pageProps} />
          <Modal
            // Nothing can be unlocked or changed with another one's session.
            arePasswordsHidden={
              Component.hidesPasswordDialogs || status === "replaced"
            }
          />
        </AppShell>
      </>
    );
  }

  if (Component.auth) {
    return null;
  }

  return (
    <>
      <LoadingScreen />
      <Component {...pageProps} />
      <Modal />
    </>
  );
}
