import { describe, expect, it } from "vitest";
import { ErrorKind, smsSegments } from "@school-os/contract";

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

  it("fits every default emergency alert text in one SMS", () => {
    // The fake school's short name; a longer real one eats into the margin.
    const school = "Cedar Hill";
    const over = [en, ar].flatMap((lang) =>
      Object.entries(lang.alerts.text)
        .map(([tpl, text]) => [tpl, smsSegments(text.replace("{{school}}", school))] as const)
        .filter(([, sms]) => sms.segments > 1)
        .map(([tpl, sms]) => `${lang === en ? "en" : "ar"} ${tpl}: ${sms.length}/${sms.single}`),
    );
    expect(over).toEqual([]);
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
