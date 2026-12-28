import { NotificationTopic } from "@prisma/client";
import { useState, useEffect } from "react";
import { CheckCircleIcon } from "@heroicons/react/20/solid";
import { useForm } from "react-hook-form";
import { clsx } from "clsx";
import { Appearance } from "src/components/settings/Appearance";
import { Toggle } from "src/components/settings/Toggle";
import { useRouter } from "next/router";
import { useSession } from "src/services/authClient";
import { rpc } from "src/services/rpc";

import { changePassword, UnsyncedEntriesError } from "src/services/crypto";

export enum SettingsStatus {
  READY = "READY",
  UPDATING = "UPDATING",
  PASSWORD_UPDATED = "PASSWORD_UPDATED",
}

const labelClasses = (error?: unknown) =>
  clsx("block text-sm", error ? "text-error" : "text-ink-muted");

export default function SettingsPage() {
  const { user } = useSession();
  const router = useRouter();
  const [status, setStatus] = useState(SettingsStatus.READY);
  const { register, handleSubmit, formState, setError, setFocus, setValue } =
    useForm();
  const { errors }: { errors: any } = formState;

  const onSubmit = async (values) => {
    const { current_password, new_password, confirm_new_password } = values;
    if (new_password !== confirm_new_password) {
      setError("confirm_new_password", {
        message: "Passwords do not match.",
      });
      setFocus("confirm_new_password");
      return;
    }

    setStatus(SettingsStatus.UPDATING);

    await changePassword(current_password, new_password)
      .then(() => {
        setStatus(SettingsStatus.PASSWORD_UPDATED);
      })
      .catch((err) => {
        if (err.message === "Incorrect password") {
          setError("current_password", {
            message: "Provided password is incorrect.",
          });
          setStatus(SettingsStatus.READY);
          setFocus("current_password");
        } else if (err instanceof UnsyncedEntriesError) {
          setError("new_password", {
            message:
              "Some of your entries haven't synced yet. Please try again once they have.",
          });
          setStatus(SettingsStatus.READY);
        } else {
          // The server saves nothing unless it can save everything, so the
          // old password still works and the user can simply try again.
          console.error(err);
          setError("new_password", {
            message: "Password could not be updated. Please try again.",
          });
          setStatus(SettingsStatus.READY);
        }
      });
  };

  useEffect(() => {
    setStatus(SettingsStatus.READY);
  }, [router.asPath]);

  if (status === SettingsStatus.PASSWORD_UPDATED) {
    return (
      <div
        className="mx-[22px] mt-6 max-w-[520px] rounded-page bg-paper-shade p-5 md:mx-10 md:mt-[34px]"
        data-test="update-password-success"
      >
        <div className="flex">
          <div className="flex-shrink-0">
            <CheckCircleIcon className="h-5 w-5 text-pen" aria-hidden="true" />
          </div>
          <div className="ml-3">
            <h3 className="font-print text-2xl leading-6">Password Updated</h3>
            <div className="mt-2 text-[15px] leading-6">
              <p>
                Your password has been updated. You&apos;ll need to enter your
                new password into any other devices you&apos;re using to access
                your journal.
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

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
          disabled={status === "UPDATING"}
          className="btn-primary"
        >
          Update Password
        </button>
      </form>
    </div>
  );
}

SettingsPage.auth = true;
