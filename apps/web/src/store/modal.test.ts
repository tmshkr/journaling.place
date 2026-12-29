import { expect, it } from "vitest";
import logoutReducer, {
  closeLogoutWarning,
  type Unsynced,
  warnBeforeLogout,
} from "./logout";
import reducer, {
  closeModal,
  selectModal,
  setLockedEdits,
  setModal,
} from "./modal";

it("asks for an earlier password only while no other dialog is open", () => {
  const shown = (...actions) => {
    const modal = actions.reduce(reducer, undefined);
    const logout = logoutReducer(undefined, { type: "init" });
    const state = { modal, logout } as any;
    const { name, isVisible, keepOpen } = selectModal(state);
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

it("shows the logout warning over a dialog that has to stay, and then that again", () => {
  let state = { modal: undefined, logout: undefined } as any;
  const dispatch = (action) => {
    state = {
      modal: reducer(state.modal, action),
      logout: logoutReducer(state.logout, action),
    };
  };
  const shown = () => {
    const { name, isVisible, keepOpen } = selectModal(state);
    return isVisible ? { name, keepOpen } : null;
  };
  const askForPassword = setModal({
    name: "PasswordInput",
    isVisible: true,
    keepOpen: true,
  });
  const password = { name: "PasswordInput", keepOpen: true };
  const warning = { name: "LogoutWarning", keepOpen: false };

  dispatch(askForPassword);
  dispatch(warnBeforeLogout({} as Unsynced));
  expect(shown()).toEqual(warning);
  dispatch(closeLogoutWarning());
  expect(shown()).toEqual(password);

  // Another tab has got the password meanwhile.
  dispatch(warnBeforeLogout({} as Unsynced));
  dispatch(setModal({ isVisible: false }));
  expect(shown()).toEqual(warning);
  dispatch(closeLogoutWarning());
  expect(shown()).toBeNull();

  dispatch(setLockedEdits({ count: 1, neverSynced: 0 }));
  dispatch(warnBeforeLogout({} as Unsynced));
  expect(shown()).toEqual(warning);
  dispatch(closeLogoutWarning());
  expect(shown()?.name).toBe("PreviousPassword");
});

it("closes a dialog only if that is the one that is open", () => {
  const review = { name: "ReviewVersions", isVisible: true, keepOpen: false };
  const open = reducer(undefined, setModal(review));
  expect(reducer(open, closeModal("PasswordInput")).isVisible).toBe(true);
  expect(reducer(open, closeModal("ReviewVersions")).isVisible).toBe(false);
});
