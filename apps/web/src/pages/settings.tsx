import { NotificationTopic } from "common/prisma/generated/enums";
import { useEffect, useRef } from "react";
import { useForm } from "react-hook-form";
import { clsx } from "clsx";
import { Appearance } from "src/components/settings/Appearance";
import { Toggle } from "src/components/settings/Toggle";
import { type SessionStatus, useSession } from "src/services/authClient";
import { rpc } from "src/services/rpc";

import {
  ChangedElsewhereError,
  changePassword,
  OldPasswordError,
  UntoldRefusalError,
} from "src/services/passwordChange";
import { useAppSelector } from "src/store";
import {
  type ChangeStep,
  selectPasswordChange,
} from "src/store/passwordChange";

const progressLabels: Partial<Record<ChangeStep, string>> = {
  syncing: "Waiting until your entries are synced…",
  encrypting: "Encrypting your entries with the new password…",
  sending: "Waiting for the server to save them…",
  unanswered: "The connection was lost. Waiting for the server…",
  confirmed: "Opening your journal with the new password…",
};

/** Why nothing that the server keeps can be changed now. */
const blockedReasons: Partial<Record<SessionStatus, string>> = {
  expired: "Your session has expired. Sign in again to change this.",
  replaced: "You can't change this while another account is signed in.",
};

const labelClasses = (error?: unknown) =>
  clsx("block text-sm", error ? "text-error" : "text-ink-muted");

export default function SettingsPage() {
  const { user, status } = useSession();
  const blockedReason = blockedReasons[status];
  // From the store, because it goes on while the user is on another page.
  const { running } = useAppSelector(selectPasswordChange);
  const isChanging = running !== null && running.userId === user?.id;
  const { register, handleSubmit, formState, setError, setFocus, reset } =
    useForm();
  const { errors, isSubmitting }: { errors: any; isSubmitting: boolean } =
    formState;
  const isMounted = useRef(false);
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  const onSubmit = async (values) => {
    const { current_password, new_password, confirm_new_password } = values;
    if (new_password !== confirm_new_password) {
      setError("confirm_new_password", {
        message: "Passwords do not match.",
      });
      setFocus("confirm_new_password");
      return;
    }

    try {
      await changePassword(current_password, new_password);
      reset();
    } catch (error) {
      if (error instanceof OldPasswordError) {
        setError("current_password", { message: error.message });
        setFocus("current_password");
        return;
      }
      if (
        error instanceof ChangedElsewhereError ||
        error instanceof UntoldRefusalError
      ) {
        setError("new_password", { message: error.message });
        return;
      }
    }
    // AppShell tells how it ended, at the top of the page.
    if (isMounted.current) window.scrollTo({ top: 0 });
  };

  const emailNotifications = new Set<NotificationTopic>(
    user!.emailNotifications,
  );

  return (
    <div className="flex max-w-[560px] flex-col gap-11 px-[22px] pb-24 pt-6 md:pl-10 md:pr-6 md:pt-[34px]">
      <Appearance />
      <section>
        <h2 className="mb-3.5 font-print text-[28px] leading-8">
          Email Notifications
        </h2>
        <BlockedReason reason={blockedReason} />
        {Object.keys(NotificationTopic).map((key) => {
          const topic = {
            prompt_of_the_day: {
              name: "Prompt of the Day",
              description: "Subscribe to the daily prompt email.",
            },
          }[key];
          if (!topic) throw new Error(`Unknown topic: ${key}`);
          return (
            <Toggle
              key={key}
              name={topic.name}
              description={topic.description}
              disabled={!!blockedReason}
              enabled={emailNotifications.has(key as NotificationTopic)}
              onToggle={async (newValue) => {
                await rpc.user.updateNotifications({
                  field: "emailNotifications",
                  topic: key as NotificationTopic,
                  subscribe: newValue,
                });
                if (newValue) {
                  emailNotifications.add(key as NotificationTopic);
                } else {
                  emailNotifications.delete(key as NotificationTopic);
                }
                user!.emailNotifications = Array.from(emailNotifications);
              }}
            />
          );
        })}
      </section>

      <form onSubmit={handleSubmit(onSubmit)}>
        <h2 className="mb-3.5 font-print text-[28px] leading-8">
          Update Journal Password
        </h2>
        <BlockedReason reason={blockedReason} />
        <label
          htmlFor="current_password"
          className={labelClasses(errors.current_password)}
        >
          {errors.current_password
            ? errors.current_password.message
            : "Current Password"}
        </label>
        <input
          type="password"
          id="current_password"
          data-test="current-password"
          {...register("current_password", {
            required: "You must provide your current password.",
          })}
          className="field mb-5 mt-0.5"
        />
        <label
          htmlFor="new_password"
          className={labelClasses(errors.new_password)}
        >
          {errors.new_password ? errors.new_password.message : "New Password"}
        </label>
        <input
          type="password"
          id="new_password"
          data-test="new-password"
          {...register("new_password", {
            required: "You must provide your new password.",
          })}
          className="field mb-5 mt-0.5"
        />
        <label
          htmlFor="confirm_new_password"
          className={labelClasses(errors.confirm_new_password)}
        >
          {errors.confirm_new_password
            ? errors.confirm_new_password.message
            : "Confirm New Password"}
        </label>
        <input
          type="password"
          data-test="confirm-password"
          id="confirm_new_password"
          {...register("confirm_new_password", {
            required: "You must confirm your new password.",
          })}
          className="field mb-5 mt-0.5"
        />
        <button
          data-test="update-password"
          disabled={isSubmitting || isChanging || !!blockedReason}
          className="btn-primary"
        >
          Update Password
        </button>
        {/* Always there, because screen readers only announce its changes. */}
        <p
          aria-live="polite"
          data-test="password-change-progress"
          className="mt-3 min-h-[20px] text-sm text-ink-muted"
        >
          {isChanging && progressLabels[running.step]}
        </p>
      </form>
    </div>
  );
}

function BlockedReason({ reason }: { reason?: string }) {
  if (!reason) return null;
  return <p className="mb-3.5 text-sm text-ink-muted">{reason}</p>;
}

SettingsPage.auth = true;
