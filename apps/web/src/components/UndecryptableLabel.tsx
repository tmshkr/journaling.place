import { LockClosedIcon } from "@heroicons/react/24/outline";

// Stands in for the text of an entry that couldn't be decrypted, in lists.
export function UndecryptableLabel() {
  return (
    <span className="flex items-center gap-1.5 text-sm italic leading-6 text-error">
      <LockClosedIcon
        className="h-[15px] w-[15px] flex-none"
        aria-hidden="true"
      />
      <span className="truncate">Unable to decrypt this entry</span>
    </span>
  );
}
