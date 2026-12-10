import { describe, expect, it } from "vitest";
import { viewerFromUrl } from "./hooks.ts";

describe("?as= (View as from the address)", () => {
  it("reads the person ID", () => {
    expect(viewerFromUrl("?as=staff-principal&languages=en")).toBe("staff-principal");
  });

  it("ignores a missing or empty value", () => {
    expect(viewerFromUrl("")).toBeUndefined();
    expect(viewerFromUrl("?as=")).toBeUndefined();
  });
});
