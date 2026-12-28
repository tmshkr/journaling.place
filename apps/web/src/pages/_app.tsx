import "src/styles/globals.css";
import "src/styles/notebook.scss";
import "src/styles/entry.scss";
import type { AppProps } from "next/app";
import { useEffect, useRef } from "react";
import { useSession } from "src/services/authClient";
import { useRouter } from "next/router";
import { getJournalCache } from "src/services/journal";
import { Provider as ReduxProvider } from "react-redux";

import { DefaultSeo } from "next-seo";

import SEO from "../../next-seo.config";

import { QueryClient, QueryClientProvider } from "react-query";

import store from "src/store";
import { useAppDispatch } from "src/store";
import { setLoading } from "src/store/loading";
import { AppShell } from "src/components/AppShell";
import { LoadingScreen } from "src/components/LoadingScreen";
import { closeJournal, setKey } from "src/services/crypto";
import { watchTheme } from "src/services/theme";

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

  // Whether this tab has had someone's entries open.
  const wasSignedIn = useRef(false);

  const handleSession = async () => {
    switch (status) {
      case "authenticated":
        dispatch(setLoading({ user: false }));
        wasSignedIn.current = true;
        await setKey();
        break;
      case "unauthenticated":
        dispatch(setLoading({ user: false }));
        if (Component.auth) {
          router.push("/");
        }
        if (wasSignedIn.current) {
          wasSignedIn.current = false;
          await closeJournal();
        }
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

  if (user) {
    return (
      <>
        <LoadingScreen />
        {/* Nothing of one account stays on the page of another. */}
        <AppShell key={user.id}>
          <Component {...pageProps} />
          <Modal />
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
