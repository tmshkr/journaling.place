import { afterEach, expect, it, vi } from "vitest";
import {
  forgetSignOut,
  noteCleanedUp,
  noteLogout,
  noteSignOut,
  pendingSignOut,
} from "./logoutMarker";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("throws nothing in a browser that blocks localStorage", () => {
  const refuse = () => {
    throw new DOMException("Blocked", "SecurityError");
  };
  vi.stubGlobal("localStorage", {
    getItem: refuse,
    setItem: refuse,
    removeItem: refuse,
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  expect(() => {
    noteSignOut({ sessionId: "it", userId: "me" });
    forgetSignOut();
    noteLogout();
    noteCleanedUp();
  }).not.toThrow();
  expect(pendingSignOut()).toBeNull();
});
