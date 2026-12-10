// Production hides the screens whose procedures the server doesn't have yet (NOT_ON_SERVER in
// apps/web/src/menu.ts). This keeps that hand-kept list honest in both directions: a missing
// procedure whose screen isn't hidden would fail in production, and a hidden screen the server now
// serves would stay "Not available yet".
import { readFile } from "node:fs/promises";
import { contract } from "@school-os/contract";
import { describe, expect, it } from "vitest";
import { router } from "./app.ts";

const procedures = (node: object, path: string[] = []): string[] =>
  Object.entries(node).flatMap(([key, value]: [string, unknown]) =>
    value && typeof value === "object"
      ? "~orpc" in value
        ? [[...path, key].join(".")]
        : procedures(value, [...path, key])
      : [],
  );

describe("screens hidden in production", () => {
  it("are exactly the namespaces the server doesn't serve yet", async () => {
    const served = new Set(procedures(router));
    const missing = new Set(
      procedures(contract)
        .filter((p) => !served.has(p))
        .map((p) => p.split(".")[0]),
    );
    const menu = await readFile(new URL("../../web/src/menu.ts", import.meta.url), "utf8");
    const list = /const NOT_ON_SERVER = new Set\(\[([^\]]*)\]\)/.exec(menu)?.[1];
    expect(list, "NOT_ON_SERVER in apps/web/src/menu.ts").toBeDefined();
    const hidden = [...(list ?? "").matchAll(/"\/?([^"]+)"/g)].map((m) => m[1]);
    const byName = (a: string | undefined, b: string | undefined) =>
      (a ?? "").localeCompare(b ?? "");
    expect(hidden.toSorted(byName)).toEqual([...missing].toSorted(byName));
  });
});
