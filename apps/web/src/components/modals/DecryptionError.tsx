import { Dialog } from "@headlessui/react";
import { cryptoStore, journalStore } from "src/services/localForage";

export function DecryptionError() {
  const clearLocalData = async () => {
    await cryptoStore.clear();
    await journalStore.clear();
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
        <p>
          You can try clearing your local data and re-syncing with the server.
        </p>
        <p>
          After clearing the local cache, you&apos;ll need to re-enter your
          password.
        </p>
      </div>
      <button type="button" onClick={clearLocalData} className="btn-primary">
        Clear Local Data
      </button>
    </>
  );
}
