import { expect, it } from "vitest";
import reducer, { selectModal, setLockedEdits, setModal } from "./modal";

it("asks for an earlier password only while no other dialog is open", () => {
  const shown = (...actions) => {
    const modal = actions.reduce(reducer, undefined);
    const { name, isVisible, keepOpen } = selectModal({ modal } as any);
    return isVisible ? { name, keepOpen } : null;
  };
  const askForPassword = setModal({
    name: "PasswordInput",
    isVisible: true,
    keepOpen: true,
  });
  const close = setModal({ isVisible: false });
  const two = { count: 2, neverSynced: 1 };
  const none = { count: 0, neverSynced: 0 };
  const previous = { name: "PreviousPassword", keepOpen: true };

  expect(shown(setLockedEdits(two))).toEqual(previous);
  expect(shown(setLockedEdits(two), askForPassword)?.name).toBe("PasswordInput");
  expect(shown(askForPassword, setLockedEdits(two))?.name).toBe("PasswordInput");
  expect(shown(askForPassword, setLockedEdits(two), close)).toEqual(previous);
  expect(shown(setLockedEdits(two), setLockedEdits(none))).toBeNull();
});
