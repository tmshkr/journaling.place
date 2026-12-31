import { useEffect, useState } from "react";
import { Dialog } from "@headlessui/react";
import { useForm } from "react-hook-form";
import { useAppSelector } from "src/store";
import { selectIsLoggingOut } from "src/store/logout";
import { selectModal } from "src/store/modal";
import { LogoutFromDialog } from "./LogoutFromDialog";
import { skippingText } from "./skippingText";

// It brings RxDB along, which a visitor who isn't signed in doesn't need.
const loadAccount = () => import("src/services/sync/account");

/**
 * Asks for the password that was in use when some edits were made, which were
 * kept on this device and never synced. It closes once no edit needs one.
 */
export function PreviousPassword() {
  const { lockedEdits } = useAppSelector(selectModal);
  // Kept while the dialog closes, when there are none any more.
  const [shownEdits, setShownEdits] = useState(lockedEdits);
  const [isSkipping, setIsSkipping] = useState(false);
  const { register, handleSubmit, formState, setError, setFocus, reset } =
    useForm({ defaultValues: { password: "" } });
  const { errors, isSubmitting } = formState;
  const isLoggingOut = useAppSelector(selectIsLoggingOut);
  const isBusy = isSubmitting || isSkipping || isLoggingOut;

  useEffect(() => {
    if (lockedEdits.count) setShownEdits(lockedEdits);
  }, [lockedEdits]);

  useEffect(() => {
    setFocus("password");
  }, []);

  const onSubmit = async ({ password }: { password: string }) => {
    try {
      const { unlockEdits } = await loadAccount();
      // The dialog stays open if other edits need another password.
      if (await unlockEdits(password)) return reset();
      setError("password", {
        message: "None of these entries were written with this password.",
      });
      setFocus("password");
    } catch (error) {
      console.error("Unable to check the password", (error as Error)?.name);
      setError("password", {
        message: "Your password couldn't be checked. Please try again.",
      });
    }
  };

  const skip = async () => {
    setIsSkipping(true);
    try {
      const { setAsideLockedEdits } = await loadAccount();
      await setAsideLockedEdits();
    } catch (error) {
      console.error("Unable to set entries aside", (error as Error)?.name);
      setError("password", {
        message: "That didn't work, and nothing was changed. Please try again.",
      });
      setIsSkipping(false);
    }
  };

  const { count } = shownEdits;
  return (
    <form
      data-test="PreviousPassword"
      onSubmit={handleSubmit(onSubmit)}
      className="flex flex-col gap-5"
    >
      <Dialog.Title as="h3" className="font-print text-[30px] leading-8">
        Previous Password
      </Dialog.Title>
      <Dialog.Description className="text-[15px] leading-6">
        {count === 1
          ? "1 entry on this device was written before your password was changed, and hasn't synced yet. Enter the password that you used then to recover it."
          : `${count} entries on this device were written before your password was changed, and haven't synced yet. Enter the password that you used then to recover them.`}
      </Dialog.Description>
      <div>
        <label
          htmlFor="previous_password"
          className="text-sm text-ink-muted"
        >
          Previous password
        </label>
        <input
          id="previous_password"
          type="password"
          autoComplete="off"
          aria-invalid={!!errors.password}
          aria-describedby="previous_password_error"
          className="field mt-0.5"
          {...register("password", {
            required: "You must provide the password.",
          })}
        />
      </div>
      <p
        id="previous_password_error"
        role="alert"
        className="text-sm leading-[21px] text-error empty:hidden"
      >
        {errors.password?.message}
      </p>
      <p className="text-sm leading-[21px] text-ink-muted">
        {skippingText(shownEdits)}
      </p>
      <div className="flex flex-wrap gap-2.5">
        <button type="submit" disabled={isBusy} className="btn-primary">
          Recover
        </button>
        <button
          type="button"
          onClick={skip}
          disabled={isBusy}
          className="btn-secondary"
        >
          Skip for now
        </button>
        <LogoutFromDialog />
      </div>
    </form>
  );
}
