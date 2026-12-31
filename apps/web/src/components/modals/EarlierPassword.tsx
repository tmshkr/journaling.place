import { type FormEvent, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

/** Asks for the password of versions that no key on this device decrypts. */
export function EarlierPassword({ onUnlocked }: { onUnlocked: () => void }) {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [isChecking, setIsChecking] = useState(false);

  async function check(event: FormEvent) {
    event.preventDefault();
    if (!password) return setError("You must provide the password.");
    setIsChecking(true);
    setError("");
    try {
      const { unlockVersions } = await import("src/services/sync/account");
      if (await unlockVersions(password)) return onUnlocked();
      setError("None of these versions was written with this password.");
    } catch (reason) {
      console.error("Unable to check the password", (reason as Error)?.name);
      setError("Your password couldn't be checked. Please try again.");
    }
    // The button that was pressed has lost the focus.
    flushSync(() => setIsChecking(false));
    input.current?.focus();
  }

  return (
    <form onSubmit={check} className="flex flex-col gap-3">
      <p className="text-sm leading-[21px]">
        To read it, enter the password that you used when you wrote it.
      </p>
      <div>
        <label htmlFor={inputId} className="text-sm text-ink-muted">
          Earlier password
        </label>
        <input
          ref={input}
          id={inputId}
          type="password"
          autoComplete="off"
          value={password}
          onChange={({ target }) => setPassword(target.value)}
          aria-invalid={!!error}
          aria-describedby={`${inputId}-error`}
          className="field mt-0.5"
        />
      </div>
      <p
        id={`${inputId}-error`}
        role="alert"
        className="text-sm leading-[21px] text-error empty:hidden"
      >
        {error}
      </p>
      <div>
        <button type="submit" disabled={isChecking} className="btn-primary">
          Show the text
        </button>
      </div>
    </form>
  );
}
