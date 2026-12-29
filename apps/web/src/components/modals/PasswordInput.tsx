import { useEffect, useState } from "react";
import { Dialog } from "@headlessui/react";
import { getSessionUser, useSession } from "src/services/authClient";
import { createKey, unlockAgain } from "src/services/crypto";
import { saltText } from "src/services/serverSalt";
import { useForm } from "react-hook-form";
import { useAppSelector } from "src/store";
import { selectIsLoggingOut } from "src/store/logout";
import { LogoutFromDialog } from "./LogoutFromDialog";

enum PasswordInputState {
  CreatePassword,
  ConfirmPassword,
  EnterPassword,
  /** The account has a password, but nothing to check the entered one with. */
  ConfirmUnchecked,
}

export function PasswordInput() {
  const { user } = useSession();
  const [passwordInputState, setPasswordInputState] = useState(
    user?.salt
      ? PasswordInputState.EnterPassword
      : PasswordInputState.CreatePassword,
  );

  const {
    register,
    handleSubmit,
    formState,
    setError,
    setFocus,
    setValue,
    reset,
  } = useForm();
  const { errors }: { errors: any } = formState;
  const isConfirmingUnchecked =
    passwordInputState === PasswordInputState.ConfirmUnchecked;
  const isConfirming =
    passwordInputState === PasswordInputState.ConfirmPassword ||
    isConfirmingUnchecked;
  /** The account's salt when the password was to be confirmed. */
  const [uncheckedSalt, setUncheckedSalt] = useState<string>();
  const salt = user && saltText(user);
  const hasErrors = Object.keys(errors).length > 0;

  function showError(error: Error) {
    // Another device can have created a password meanwhile.
    const hasPassword = !isConfirming || !!getSessionUser()?.salt;
    if (!hasPassword) {
      console.error("Unable to create the password", error?.name);
      setError("confirm_password", {
        message: "Your password couldn't be saved. Please try again.",
      });
      return;
    }

    const isWrong = error.message === "Decryption failed";
    if (isConfirming) {
      setPasswordInputState(PasswordInputState.EnterPassword);
      setValue("password", "");
    }
    const incorrect = isConfirming
      ? "Your account already has another password. Please enter that one."
      : "Incorrect password.";
    setError("password", {
      message: isWrong
        ? incorrect
        : "Your password couldn't be checked. Please try again.",
    });
    if (isWrong) {
      setFocus("password");
    } else {
      console.error("Unable to check the password", error?.name);
      // It may have been changed again since this dialog opened.
      unlockAgain().catch(() => {});
    }
  }

  function askToConfirm(state: PasswordInputState) {
    setPasswordInputState(state);
    setValue("confirm_password", "");
  }

  async function openWith(password: string) {
    try {
      const unchecked = await createKey(password, {
        confirmedSalt: isConfirmingUnchecked ? uncheckedSalt : undefined,
      });
      if (!unchecked) return;
      setUncheckedSalt(unchecked);
      askToConfirm(PasswordInputState.ConfirmUnchecked);
    } catch (error) {
      showError(error as Error);
    }
  }

  const onSubmit = async (values) => {
    const { password, confirm_password } = values;

    switch (passwordInputState) {
      case PasswordInputState.CreatePassword:
        askToConfirm(PasswordInputState.ConfirmPassword);
        return;
      case PasswordInputState.ConfirmPassword:
      case PasswordInputState.ConfirmUnchecked:
        if (password !== confirm_password) {
          setError("confirm_password", {
            message: "Passwords do not match.",
          });
          setFocus("confirm_password");
          return;
        }
        await openWith(password);
        break;
      case PasswordInputState.EnterPassword:
        await openWith(password);
        break;
      default:
        throw new Error("Invalid password input state.");
    }
  };

  // Once the field is there, which it isn't yet when the step is changed.
  useEffect(() => {
    setFocus(isConfirming ? "confirm_password" : "password");
  }, [isConfirming]);

  useEffect(() => {
    if (!isConfirmingUnchecked || salt === uncheckedSalt) return;
    // The password was changed elsewhere, so this one is no longer about it.
    setPasswordInputState(PasswordInputState.EnterPassword);
    reset();
  }, [salt, uncheckedSalt, isConfirmingUnchecked]);

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-5">
      <Dialog.Title as="h3" className="font-print text-[30px] leading-8">
        {passwordInputState === PasswordInputState.EnterPassword ||
        isConfirmingUnchecked
          ? "Journal Password"
          : "Create Password"}
      </Dialog.Title>
      <div>
        <label
          htmlFor={isConfirming ? "confirm_password" : "password"}
          className="text-sm text-ink-muted"
        >
          {isConfirming ? "Confirm Password" : "Password"}
        </label>
        {isConfirming ? (
          <input
            id="confirm_password"
            aria-label="confirm password"
            type="password"
            className="field mt-0.5"
            disabled={hasErrors}
            {...register("confirm_password", {
              required: "You must confirm your password.",
            })}
          />
        ) : (
          <input
            id="password"
            aria-label="enter password"
            type="password"
            className="field mt-0.5"
            {...register("password", {
              required: "You must provide your password.",
            })}
          />
        )}
      </div>
      <InputDescription {...{ errors, hasErrors, passwordInputState }} />
      <div className="flex flex-wrap gap-2.5">
        <SubmitButton
          {...{
            passwordInputState,
            hasErrors,
            reset,
            setPasswordInputState,
          }}
        />
        <LogoutFromDialog />
      </div>
    </form>
  );
}

function InputDescription({ passwordInputState, errors, hasErrors }) {
  if (hasErrors) {
    return Object.keys(errors).map((key) => (
      <Dialog.Description
        key={key}
        className="text-sm leading-[21px] text-error"
      >
        {errors[key].message}
      </Dialog.Description>
    ));
  }

  switch (passwordInputState) {
    case PasswordInputState.CreatePassword:
      return (
        <Dialog.Description className="text-sm leading-[21px] text-ink-muted">
          Please enter a password to encrypt your journal.
          <br />
          Use a strong password and store it in a safe place.
          <br />
          <strong className="font-semibold text-ink">
            If you lose your password, your data cannot be recovered.
          </strong>
        </Dialog.Description>
      );
    case PasswordInputState.ConfirmPassword:
      return (
        <Dialog.Description className="text-sm leading-[21px] text-ink-muted">
          Please confirm your password.
        </Dialog.Description>
      );
    case PasswordInputState.ConfirmUnchecked:
      return (
        <Dialog.Description className="text-sm leading-[21px] text-ink-muted">
          You have no entries yet to check your password with, so please enter
          it again.
          <br />
          <strong className="font-semibold text-ink">
            From now on, your journal only opens with this password.
          </strong>
        </Dialog.Description>
      );
    case PasswordInputState.EnterPassword:
      return (
        <Dialog.Description className="text-sm leading-[21px] text-ink-muted">
          Please enter your password to access your journal.
        </Dialog.Description>
      );
    default:
      throw new Error("Invalid password input state.");
  }
}

function SubmitButton({
  passwordInputState,
  hasErrors,
  reset,
  setPasswordInputState,
}) {
  // A key that is stored now would stay after the logout.
  const isLoggingOut = useAppSelector(selectIsLoggingOut);
  switch (passwordInputState) {
    case PasswordInputState.CreatePassword:
      return (
        <button
          id="password_submit"
          type="submit"
          disabled={isLoggingOut}
          className="btn-primary"
        >
          Next
        </button>
      );
    case PasswordInputState.ConfirmPassword:
    case PasswordInputState.ConfirmUnchecked:
      return hasErrors ? (
        <button
          id="password_submit"
          onClick={(e) => {
            e.preventDefault();
            setPasswordInputState(
              passwordInputState === PasswordInputState.ConfirmUnchecked
                ? PasswordInputState.EnterPassword
                : PasswordInputState.CreatePassword,
            );
            reset();
          }}
          disabled={isLoggingOut}
          className="btn-primary"
        >
          Try Again
        </button>
      ) : (
        <button
          id="password_submit"
          type="submit"
          disabled={isLoggingOut}
          className="btn-primary"
        >
          Submit
        </button>
      );
    case PasswordInputState.EnterPassword:
      return (
        <button
          id="password_submit"
          type="submit"
          disabled={isLoggingOut}
          className="btn-primary"
        >
          Submit
        </button>
      );
    default:
      throw new Error("Invalid password input state.");
  }
}
