import { describe, expect, it } from "vitest";
import { ErrorKind } from "@school-os/contract";

import { ar } from "./ar.ts";
import { en } from "./en.ts";

/** Keys with plural suffixes removed, since Arabic has more plural forms than English. */
function keys(obj: object, prefix = ""): string[] {
  return Object.entries(obj).flatMap(([k, v]) =>
    typeof v === "object" && v !== null
      ? keys(v, `${prefix}${k}.`)
      : [`${prefix}${k.replace(/_(zero|one|two|few|many|other)$/, "")}`],
  );
}

describe("translations", () => {
  it("has every English string in Arabic", () => {
    const arabic = new Set(keys(ar));
    expect([...new Set(keys(en))].filter((k) => !arabic.has(k))).toEqual([]);
  });

  it("has a message for every API error kind, and no other", () => {
    const kinds = [...ErrorKind.options].sort();
    expect(Object.keys(en.errors).sort()).toEqual(kinds);
    expect(Object.keys(ar.errors).sort()).toEqual(kinds);
  });

  it("gives Arabic plurals all six forms", () => {
    const flat = keys(ar).length;
    // "expected_other" is a feedback category, not a plural.
    const plurals = JSON.stringify(ar).match(/(?<!"expected)_other"/g)?.length ?? 0;
    for (const form of ["zero", "one", "two", "few", "many"]) {
      expect(JSON.stringify(ar).match(new RegExp(`_${form}"`, "g"))?.length ?? 0).toBe(plurals);
    }
    expect(flat).toBeGreaterThan(0);
  });
});
