import { expect, it } from "vitest";
import reducer, {
  type LogoutFailure,
  logoutFailed,
  noteStillSignedIn,
} from "./logout";

it("says that the user is still logged in once the server can't end it any more", () => {
  const after = (failure: LogoutFailure) =>
    reducer(reducer(undefined, logoutFailed(failure)), noteStillSignedIn())
      .failure;
  expect(after("late")).toBe("signedIn");
  expect(after("server")).toBe("signedIn");
  // It's about something else.
  expect(after("offline")).toBe("offline");
  // The user has dismissed the message.
  expect(reducer(undefined, noteStillSignedIn()).failure).toBeNull();
});
