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
  const previous = { name: "PreviousPassword", keepOpen: true };

  expect(shown(setLockedEdits(2))).toEqual(previous);
  expect(shown(setLockedEdits(2), askForPassword)?.name).toBe("PasswordInput");
  expect(shown(askForPassword, setLockedEdits(2))?.name).toBe("PasswordInput");
  expect(shown(askForPassword, setLockedEdits(2), close)).toEqual(previous);
  expect(shown(setLockedEdits(2), setLockedEdits(0))).toBeNull();
});
