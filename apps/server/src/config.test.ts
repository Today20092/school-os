import { describe, expect, it } from "vitest";
import { missingForProduction, parseConfig } from "./config.ts";

describe("server config", () => {
  it("treats an unset NODE_ENV as production, so dev conveniences fail closed", () => {
    expect(parseConfig({}).dev).toBe(false);
    expect(parseConfig({ NODE_ENV: "production" }).dev).toBe(false);
    expect(parseConfig({ NODE_ENV: "development" }).dev).toBe(true);
    expect(parseConfig({ NODE_ENV: "test" }).dev).toBe(true);
  });

  it("refuses to start production without a session secret and email", () => {
    expect(missingForProduction(parseConfig({}))).toEqual(["BETTER_AUTH_SECRET", "SMTP_URL"]);
    expect(missingForProduction(parseConfig({ NODE_ENV: "development" }))).toEqual([]);
    const ready = parseConfig({ BETTER_AUTH_SECRET: "x".repeat(32), SMTP_URL: "smtp://mail" });
    expect(missingForProduction(ready)).toEqual([]);
  });

  it("reads empty variables as unset and rejects a short secret", () => {
    expect(parseConfig({ SMTP_URL: "" }).SMTP_URL).toBeUndefined();
    expect(() => parseConfig({ BETTER_AUTH_SECRET: "short" })).toThrow(/32 characters/);
    expect(parseConfig({ PORT: "8080" }).PORT).toBe(8080);
  });
});
