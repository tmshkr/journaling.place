import { Fragment, useState, useEffect, useRef } from "react";
import { Dialog, Transition } from "@headlessui/react";
import {
  ArrowDownOnSquareIcon,
  Bars3BottomLeftIcon,
  CloudIcon,
  FolderIcon,
  HomeIcon,
  XMarkIcon,
  Cog6ToothIcon,
  LockClosedIcon,
  ExclamationCircleIcon,
  TrashIcon,
} from "@heroicons/react/24/outline";
import { ArrowPathIcon } from "@heroicons/react/20/solid";
import { clsx } from "clsx";

import { useAppSelector } from "src/store";
import { useSession } from "src/services/authClient";
import { getPathRoot } from "src/utils/path";
import {
  NetworkStatus,
  selectHasFailedSave,
  selectIsWaitingForServer,
  selectNetworkStatus,
} from "src/store/network";

import { NotebookIcon } from "./NotebookIcon";
import { PasswordChangeNotice } from "./PasswordChangeNotice";
import { SearchBar } from "./SearchBar";
import { SearchResults } from "./SearchResults";
import { SessionNotices } from "./SessionNotices";
import { SetAsideNotice } from "./SetAsideNotice";
import { FloatingActionButton } from "src/components/FloatingActionButton";

import Link from "next/link";
import { useRouter } from "next/router";
import { logout } from "src/services/auth";
import { selectLogout } from "src/store/logout";

import styles from "./AppShell.module.css";

const statusLabels: Record<NetworkStatus, string> = {
  idle: "Not synced yet",
  pending: "Syncing",
  succeeded: "Synced",
  saved: "Saved on this device",
  failed: "Couldn't sync",
};

export function AppShell({ children }) {
  const spinnerTimeoutRef: any = useRef(null);
  const [statusIcon, setStatusIcon] = useState(NetworkStatus.idle);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [searchResults, setSearchResults] = useState([]);
  const [search, setSearch] = useState("");

  const router = useRouter();
  const { user, status } = useSession();
  const networkStatus = useAppSelector(selectNetworkStatus);
  const isWaitingForServer = useAppSelector(selectIsWaitingForServer);
  const hasFailedSave = useAppSelector(selectHasFailedSave);
  const { isRunning: isLoggingOut } = useAppSelector(selectLogout);
  const statusLabel = hasFailedSave
    ? "Couldn't save on this device"
    : statusLabels[statusIcon];

  useEffect(() => {
    clearTimeout(spinnerTimeoutRef.current);
    if (networkStatus === NetworkStatus.pending) {
      setStatusIcon(networkStatus);
    } else {
      spinnerTimeoutRef.current = setTimeout(() => {
        setStatusIcon(networkStatus);
      }, 500);
    }
  }, [networkStatus]);

  const statusIcons = {
    pending: (
      <ArrowPathIcon
        data-test="network-pending"
        className={clsx("h-[22px] w-[22px]", styles.spinning)}
        aria-hidden="true"
      />
    ),
    succeeded: (
      <CloudIcon
        data-test="network-succeeded"
        className="h-[22px] w-[22px]"
        aria-hidden="true"
      />
    ),
    saved: (
      <ArrowDownOnSquareIcon
        data-test="network-saved"
        className="h-[22px] w-[22px]"
        aria-hidden="true"
      />
    ),
    idle: (
      <CloudIcon
        data-test="network-idle"
        className="h-[22px] w-[22px]"
        aria-hidden="true"
      />
    ),
    failed: (
      <ExclamationCircleIcon
        data-test="network-error"
        className="h-[22px] w-[22px]"
        aria-hidden="true"
      />
    ),
  };

  const pathRoot = getPathRoot(router.pathname);

  const navigation = [
    { name: "Home", href: "/", icon: HomeIcon, current: pathRoot === "/" },
    {
      name: "Journal",
      href: "/journal",
      icon: FolderIcon,
      current: pathRoot === "/journal",
    },
    {
      name: "Trash",
      href: "/trash",
      icon: TrashIcon,
      current: pathRoot === "/trash",
    },
    {
      name: "Settings",
      href: "/settings",
      icon: Cog6ToothIcon,
      current: pathRoot === "/settings",
    },
    {
      name: isLoggingOut ? "Logging out…" : "Log Out",
      onClick: () => logout(),
      icon: LockClosedIcon,
    },
  ];

  return (
    <div data-test="app-shell" className="cover min-h-screen">
      {/* Screen readers don't read a link again when its name changes. */}
      <p aria-live="polite" className="sr-only">
        {isLoggingOut && "Logging out…"}
      </p>
      <Transition.Root show={sidebarOpen} as={Fragment}>
        <Dialog
          as="div"
          className="relative z-40 md:hidden"
          onClose={setSidebarOpen}
        >
          <Transition.Child
            as={Fragment}
            enter="transition-opacity ease-linear duration-300"
            enterFrom="opacity-0"
            enterTo="opacity-100"
            leave="transition-opacity ease-linear duration-300"
            leaveFrom="opacity-100"
            leaveTo="opacity-0"
          >
            <div className="fixed inset-0 bg-scrim" />
          </Transition.Child>

          <div className="fixed inset-0 z-40 flex">
            <Transition.Child
              as={Fragment}
              enter="transition ease-in-out duration-300 transform"
              enterFrom="-translate-x-full"
              enterTo="translate-x-0"
              leave="transition ease-in-out duration-300 transform"
              leaveFrom="translate-x-0"
              leaveTo="-translate-x-full"
            >
              <Dialog.Panel className="cover relative flex w-[290px] max-w-[calc(100vw-56px)] flex-col rounded-r-[18px]">
                <button
                  type="button"
                  className="absolute -right-[50px] top-2 grid h-11 w-11 place-items-center rounded-full"
                  onClick={() => setSidebarOpen(false)}
                >
                  <span className="sr-only">Close sidebar</span>
                  <XMarkIcon className="h-6 w-6" aria-hidden="true" />
                </button>
                <div className="flex flex-1 flex-col gap-6 overflow-y-auto pl-5 pt-[22px]">
                  <Brand onNavigate={() => setSidebarOpen(false)} />
                  <Navigation
                    items={navigation}
                    onNavigate={() => setSidebarOpen(false)}
                  />
                </div>
              </Dialog.Panel>
            </Transition.Child>
          </div>
        </Dialog>
      </Transition.Root>

      <div className="fixed inset-y-0 hidden w-56 flex-col gap-7 overflow-y-auto pb-6 pl-6 pt-[26px] md:flex">
        <Brand />
        <Navigation items={navigation} />
      </div>

      <div className="md:py-3 md:pl-56 md:pr-3.5">
        <div className="shell-page flex min-h-screen flex-col md:min-h-[calc(100vh-24px)]">
          <div
            className={clsx(
              "shell-header sticky top-0 z-20 flex items-center gap-1 px-1.5 py-2 md:gap-4 md:pb-0 md:pl-10 md:pr-6 md:pt-2.5",
              // Below the page's inner shadow, until there are search results,
              // which cover the new-entry button.
              searchResults.length === 0 && "md:z-10",
            )}
          >
            <button
              type="button"
              className="grid h-11 w-11 flex-none place-items-center rounded-md text-cover-ink md:hidden"
              onClick={() => setSidebarOpen(true)}
            >
              <span className="sr-only">Open sidebar</span>
              <Bars3BottomLeftIcon
                className="h-[22px] w-[22px]"
                aria-hidden="true"
              />
            </button>
            <SearchBar {...{ search, setSearch, setSearchResults, user }} />
            {/* What role="status" does. The tests find the journal grid's by
                that role, as the only one on the page. */}
            <div
              aria-live="polite"
              aria-atomic="true"
              data-test="network-status"
              title={statusLabel}
              className="grid h-11 w-11 flex-none place-items-center"
            >
              <span className="sr-only">{statusLabel}</span>
              {statusIcons[statusIcon]}
            </div>

            <SearchResults
              {...{ search, setSearch, searchResults, setSearchResults }}
            />
          </div>

          <main className="shell-main flex flex-1 flex-col">
            {isWaitingForServer && (
              <p
                role="alert"
                className="bg-paper-shade px-[22px] py-3 text-sm md:px-10"
              >
                Waiting for a connection to open your journal.
              </p>
            )}
            <SessionNotices />
            {status !== "replaced" && <PasswordChangeNotice />}
            {hasFailedSave && status !== "replaced" && (
              <p
                role="alert"
                className="bg-paper-shade px-[22px] py-3 text-sm text-error md:px-10"
              >
                Your latest changes aren&apos;t saved yet. Keep this tab open
                while the app tries again.
              </p>
            )}
            <SetAsideNotice />
            {children}
          </main>
          <FloatingActionButton />
        </div>
      </div>
    </div>
  );
}

function Brand({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <Link
      href="/"
      onClick={onNavigate}
      className="flex flex-none items-center gap-3 self-start rounded-sm"
    >
      <NotebookIcon className="flex-none" />
      <h1 className="font-print text-2xl leading-7">journaling.place</h1>
    </Link>
  );
}

function Navigation({
  items,
  onNavigate,
}: {
  items: any[];
  onNavigate?: () => void;
}) {
  return (
    <nav aria-label="Main" className="flex flex-col gap-0.5">
      {items.map((item) => (
        <Link
          key={item.name}
          href={item.href ? item.href : "#"}
          aria-current={item.current ? "page" : undefined}
          onClick={(event) => {
            // Going to "#" would open a new entry in place of the one on screen.
            if (!item.href) event.preventDefault();
            item.onClick?.();
            onNavigate?.();
          }}
          className={clsx(
            "flex h-11 items-center gap-3 rounded-l-md text-[15px] -outline-offset-2 hover:text-cover-ink",
            item.current ? "font-semibold text-cover-ink" : "text-cover-muted",
            // It stays in the left half of the screen, also in the drawer on a
            // phone, because "Log out anyway" opens in the right one.
            !item.href && "max-w-[calc(50vw-20px)]",
          )}
        >
          <item.icon className="h-5 w-5 flex-none" aria-hidden="true" />
          {item.name}
          {item.current && (
            <span className="ribbon-tab ml-auto" aria-hidden="true" />
          )}
        </Link>
      ))}
    </nav>
  );
}
