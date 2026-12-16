import { describe, expect, it } from "vitest";
import { errorKind, format } from "./log.ts";

describe("server log", () => {
  it("writes one JSON line with the level, message and fields", () => {
    const line = format("info", "school-os server started", { port: 3000 });
    expect(line).not.toContain("\n");
    expect(JSON.parse(line)).toEqual({
      level: "info",
      message: "school-os server started",
      port: 3000,
    });
  });

  it("logs an error by its kind only, never a message that can carry query values", () => {
    const error = Object.assign(new Error("insert failed: params: mum@example.test"), {
      code: "23505",
    });
    const line = format("error", "postgres pool error", { error });
    expect(JSON.parse(line)).toEqual({
      level: "error",
      message: "postgres pool error",
      error: { name: "Error", code: "23505" },
    });
    expect(line).not.toContain("example.test");
  });

  it("reduces an error to its kind, without a message that could carry an address", () => {
    const smtp = Object.assign(new Error("550 rejected mum@example.test"), { code: "EENVELOPE" });
    const kind = errorKind(new AggregateError([smtp, new TypeError("+15550001")], "not delivered"));
    expect(kind).toEqual({
      name: "AggregateError",
      errors: [{ name: "Error", code: "EENVELOPE" }, { name: "TypeError" }],
    });
    expect(JSON.stringify(kind)).not.toMatch(/example\.test|1555/);
    expect(errorKind("oops")).toEqual({ name: "string" });
  });
});
