import { describe, expect, it } from "vitest";
import { APP_SWITCHES, assertRealHome, cleanEnv } from "../e2e/support/env.ts";

describe("the e2e app environment", () => {
  it("passes the real home whatever HOME the process inherited", () => {
    const env = cleanEnv({ HOME: "/tmp/fake-home", PATH: "/bin", PNPM_HOME: "/x" }, "/Users/real");
    expect(env["HOME"]).toBe("/Users/real");
    expect(env["PATH"]).toBe("/bin");
    expect(env["PNPM_HOME"]).toBeUndefined();
  });

  it("refuses an environment whose HOME is not the real home", () => {
    expect(() => assertRealHome({ HOME: "/tmp/fake-home" }, "/Users/real")).toThrow(
      /refusing to launch/,
    );
    expect(() => assertRealHome({}, "/Users/real")).toThrow(/\(unset\)/);
    expect(() => assertRealHome({ HOME: "/Users/real" }, "/Users/real")).not.toThrow();
  });

  it("keeps the app off the owner's keychain", () => {
    expect(APP_SWITCHES).toContain("--use-mock-keychain");
  });
});
