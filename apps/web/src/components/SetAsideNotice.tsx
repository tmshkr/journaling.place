import { useEffect, useRef, useState } from "react";
import { useSession } from "src/services/authClient";
import { useAppDispatch } from "src/store";
import { setModal } from "src/store/modal";
import { useSetAside } from "src/store/setAside";
import { ignoreHeldKey } from "src/utils/ignoreHeldKey";
import { setAsideText } from "./setAsideText";

/** How long nothing has been typed when the user has stopped, in ms. */
const TYPING_PAUSE = 2000;

const isInEditor = ({ target }: Event) =>
  target instanceof Element && !!target.closest(".ql-editor");

/**
 * The value, or the one before while the user is typing in the editor. So the
 * line of text that they are writing doesn't move.
 */
function useWhenNotTyping<Value>(value: Value) {
  const [shown, setShown] = useState(value);
  const typedAt = useRef(-Infinity);

  useEffect(() => {
    const noteTyping = (event: Event) => {
      if (isInEditor(event)) typedAt.current = performance.now();
    };
    // Quill handles some keys itself, and those cause no input event.
    const events = ["keydown", "input"];
    events.forEach((name) => document.addEventListener(name, noteTyping, true));
    return () =>
      events.forEach((name) =>
        document.removeEventListener(name, noteTyping, true)
      );
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function showOnceIdle() {
      const wait = typedAt.current + TYPING_PAUSE - performance.now();
      if (wait > 0) timer = setTimeout(showOnceIdle, wait);
      else setShown(value);
    }
    showOnceIdle();
    return () => clearTimeout(timer);
  }, [value]);

  return shown;
}

/**
 * Tells on every page that entries have versions that were set aside, and opens
 * the dialog to review them.
 */
export function SetAsideNotice() {
  const dispatch = useAppDispatch();
  const versions = useWhenNotTyping(useSetAside());

  const isSignedIn = useSession().status === "authenticated";
  const hasVersions = versions.length > 0;

  // The dialog has to open without a connection too, which may be lost before
  // there is a version to review. If this fails, the dialog tries again.
  useEffect(() => {
    if (isSignedIn) import("./ReadOnlyEntry").catch(() => {});
  }, [isSignedIn]);

  const review = () =>
    dispatch(
      setModal({ name: "ReviewVersions", isVisible: true, keepOpen: false })
    );

  return (
    // Always there, because screen readers only tell of changes in it.
    <div aria-live="polite">
      {hasVersions && (
        <div
          data-test="set-aside-notice"
          className="flex flex-wrap items-center gap-x-5 gap-y-2 bg-paper-shade px-[22px] py-3 text-sm md:px-10"
        >
          <p>{setAsideText(versions)}</p>
          <button
            type="button"
            onClick={review}
            onKeyDown={ignoreHeldKey}
            className="font-medium text-pen underline"
          >
            Review
          </button>
        </div>
      )}
    </div>
  );
}
