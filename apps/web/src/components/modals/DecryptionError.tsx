import { useEffect, useState } from "react";
import { Dialog } from "@headlessui/react";
import { clearLocalData, hasUnsyncedEntries } from "src/services/auth";
import { useAppSelector } from "src/store";
import { selectIsLoggingOut } from "src/store/logout";
import { LogoutFromDialog } from "./LogoutFromDialog";

export function DecryptionError() {
  const isLoggingOut = useAppSelector(selectIsLoggingOut);
  // Null until it's known.
  const [keepEntries, setKeepEntries] = useState<boolean | null>(null);

  useEffect(() => {
    hasUnsyncedEntries().then(setKeepEntries);
  }, []);

  const clearAndReload = async () => {
    // Again, because another tab can have saved one meanwhile.
    await clearLocalData({
      keepEntries: keepEntries || (await hasUnsyncedEntries()),
    }).catch((error) =>
      console.error("Unable to clear the local data", error?.name)
    );
    // Even then, because the keys are gone and the password has to be entered.
    window.location.reload();
  };

  return (
    <>
      <Dialog.Title as="h3" className="font-print text-[28px] leading-[30px]">
        Decryption Error
      </Dialog.Title>
      <div className="my-5 space-y-3 text-[15px] leading-6">
        <p>
          There was an error decrypting your journal. This could be because
          you&apos;ve changed your password, or entered an incorrect password.
        </p>
        {keepEntries ? (
          <p>
            Some entries on this device aren&apos;t synced yet, so clearing your
            local data only removes your password from it and keeps the entries.
          </p>
        ) : (
          <p>
            Clearing your local data removes your password and the entries from
            this device. The entries then sync from the server again.
          </p>
        )}
        <p>After that, you&apos;ll need to re-enter your password.</p>
      </div>
      <div className="flex flex-wrap gap-2.5">
        <button
          type="button"
          onClick={clearAndReload}
          disabled={keepEntries === null || isLoggingOut}
          className="btn-primary"
        >
          Clear Local Data
        </button>
        <LogoutFromDialog />
      </div>
    </>
  );
}
