import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appEnv, apps, env, variables } from "./index.ts";
import type { AppName, VariableName } from "./index.ts";

const webEnv = {
  MONGO_URI: "mongodb://localhost/test",
  BETTER_AUTH_SECRET: "auth-secret",
  BETTER_AUTH_URL: "http://localhost:8080",
  EMAIL_SECRET: "email-secret",
  EMAIL_SERVER: "smtp://localhost:1025",
  EMAIL_FROM: "Journaling Place <hi@example.com>",
  ROOT_DIR: "/app",
};

describe("variables", () => {
  it.each(Object.entries(variables))("%s has a description", (_, schema) => {
    expect(schema.description).toBeTruthy();
  });
});

describe("env", () => {
  beforeEach(() => {
    for (const name of Object.keys(variables)) vi.stubEnv(name, undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reads a variable, and sees later changes to it", () => {
    vi.stubEnv("EMAIL_SECRET", "one");
    expect(env.EMAIL_SECRET).toBe("one");
    vi.stubEnv("EMAIL_SECRET", "two");
    expect(env.EMAIL_SECRET).toBe("two");
  });

  it("checks only the variable that is read", () => {
    vi.stubEnv("EMAIL_SECRET", "one");
    vi.stubEnv("MONGO_URI", "not a database");
    expect(env.EMAIL_SECRET).toBe("one");
  });

  it.each([undefined, ""])("rejects a required variable set to %j", (value) => {
    vi.stubEnv("MONGO_URI", value);
    expect(() => env.MONGO_URI).toThrow(/MONGO_URI is required/);
  });

  it("treats a blank optional variable as unset", () => {
    vi.stubEnv("TEST_USER_EMAIL", "");
    expect(env.TEST_USER_EMAIL).toBeUndefined();
  });

  it.each([
    [undefined, false],
    ["", false],
    ["0", false],
    ["false", false],
    ["1", true],
    ["true", true],
  ])("reads a flag set to %j as %j", (value, expected) => {
    vi.stubEnv("FOLLOW_UP_QUESTIONS", value);
    expect(env.FOLLOW_UP_QUESTIONS).toBe(expected);
  });

  it("rejects a flag that is neither on nor off", () => {
    vi.stubEnv("FOLLOW_UP_QUESTIONS", "yes");
    expect(() => env.FOLLOW_UP_QUESTIONS).toThrow(/FOLLOW_UP_QUESTIONS/);
  });

  it("rejects a variable that isn't declared", () => {
    expect(() => (env as any).NOT_DECLARED).toThrow(/NOT_DECLARED/);
  });
});

describe("appEnv", () => {
  it("returns the app's variables as strings, and no others", () => {
    const source = {
      ...webEnv,
      FOLLOW_UP_QUESTIONS: "1",
      TEST_USER_EMAIL: "",
      CF_SKIP_TOKEN: "for e2e only",
      SOMETHING_ELSE: "x",
    };
    expect(appEnv("web", source)).toEqual({
      ...webEnv,
      FOLLOW_UP_QUESTIONS: "1",
    });
  });

  it("doesn't give the tRPC server the email settings", () => {
    const { MONGO_URI, BETTER_AUTH_SECRET, BETTER_AUTH_URL } = webEnv;
    expect(appEnv("trpc-server", webEnv)).toEqual({
      MONGO_URI,
      BETTER_AUTH_SECRET,
      BETTER_AUTH_URL,
    });
  });

  it("lists every problem, with the variable's description", () => {
    const source = { ...webEnv, MONGO_URI: "", BETTER_AUTH_URL: "localhost" };
    const check = () => appEnv("web", source);
    expect(check).toThrow(/web/);
    expect(check).toThrow(/MONGO_URI is required/);
    expect(check).toThrow(variables.MONGO_URI.description);
    expect(check).toThrow(/BETTER_AUTH_URL must/);
  });

  it.each(Object.keys(variables) as VariableName[])(
    "never shows a bad value of %s",
    (name) => {
      const [app] = Object.entries(apps).find(([, names]) =>
        (names as VariableName[]).includes(name),
      )!;
      try {
        appEnv(app as AppName, { [name]: "leaked secret" });
      } catch (err) {
        expect(String(err)).not.toContain("leaked secret");
      }
    },
  );
});
