import { describe, expect, it } from "vitest";
import { toCsv } from "./csv.ts";

describe("toCsv", () => {
  it("quotes cells, doubles quotes and joins rows with CRLF", () => {
    expect(
      toCsv([
        ["a", 'say "hi"'],
        [1, null],
      ]),
    ).toBe('"a","say ""hi"""\r\n"1",""');
  });

  it("stops a spreadsheet running a cell as a formula", () => {
    expect(toCsv([["=SUM(A1)", "+1", "-x", "@cmd", "\tx", "\rx"]])).toBe(
      `"'=SUM(A1)","'+1","'-x","'@cmd","'\tx","'\rx"`,
    );
  });

  it("leaves numbers alone, negative ones too", () => {
    expect(toCsv([[-3, 4.5]])).toBe('"-3","4.5"');
  });
});
