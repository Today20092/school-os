import { describe, expect, it } from "vitest";

import { fold, toICalendar, toUtc } from "./ical.ts";

describe("toUtc", () => {
  it("handles standard and daylight time in the school's zone", () => {
    expect(toUtc("2026-12-09T08:00:00", "America/New_York")).toBe("20261209T130000Z");
    expect(toUtc("2026-06-09T08:00:00", "America/New_York")).toBe("20260609T120000Z");
  });
});

describe("fold", () => {
  it("folds at 75 octets without splitting an Arabic character", () => {
    const line = "SUMMARY:" + "اختبار ".repeat(20);
    const folded = fold(line).split("\r\n");
    expect(folded.length).toBeGreaterThan(1);
    for (const part of folded)
      expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(75);
    expect(folded.map((p, i) => (i ? p.slice(1) : p)).join("")).toBe(line);
  });
});

describe("toICalendar", () => {
  const ics = toICalendar({
    name: "Cedar Hill, school events",
    host: "cedarhill.example",
    timeZone: "America/New_York",
    stamp: "2026-12-09T07:00:00",
    events: [
      {
        id: "ev-1",
        title: "Winter break; no school",
        start: "2026-12-21",
        end: "2027-01-01",
        allDay: true,
      },
      {
        id: "ev-2",
        title: "Open house, all welcome",
        start: "2026-12-10T18:00:00",
        end: "2026-12-10T19:30:00",
        allDay: false,
        cancelled: true,
      },
    ],
  });

  it("is valid RFC 5545: CRLF lines, required properties, escaped text", () => {
    expect(ics.endsWith("\r\n")).toBe(true);
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/\n/);
    const lines = ics.split("\r\n");
    expect(lines.slice(0, 3)).toEqual([
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//school-os//calendar//EN",
    ]);
    expect(lines.filter((l) => l === "BEGIN:VEVENT")).toHaveLength(2);
    expect(lines.filter((l) => l.startsWith("DTSTAMP:"))).toHaveLength(2);
    expect(lines).toContain("UID:ev-1@cedarhill.example");
    expect(lines).toContain("SUMMARY:Winter break\\; no school");
    expect(lines).toContain("NAME:Cedar Hill\\, school events");
  });

  it("ends all-day events the day after (exclusive) and marks cancellations", () => {
    expect(ics).toContain("DTSTART;VALUE=DATE:20261221\r\nDTEND;VALUE=DATE:20270102");
    expect(ics).toContain("DTSTART:20261210T230000Z");
    expect(ics).toContain("STATUS:CANCELLED");
  });
});

/** The RFC 5545 rules a calendar app rejects a feed for, checked on the raw text. */
function rfc5545Problems(ics: string): string[] {
  const problems: string[] = [];
  if (!ics.endsWith("\r\n")) problems.push("must end with CRLF");
  const physical = ics.slice(0, -2).split("\r\n");
  for (const l of physical) {
    if (l.includes("\n") || l.includes("\r")) problems.push(`bare line break in ${l}`);
    if (new TextEncoder().encode(l).length > 75) problems.push(`line over 75 octets: ${l}`);
  }
  // Unfold (3.1), then check structure.
  const lines: string[] = [];
  for (const l of physical) {
    if (/^[ \t]/.test(l) && lines.length) lines[lines.length - 1] += l.slice(1);
    else lines.push(l);
  }
  if (lines[0] !== "BEGIN:VCALENDAR" || lines.at(-1) !== "END:VCALENDAR")
    problems.push("not wrapped in VCALENDAR");
  const stack: string[] = [];
  let props = new Map<string, string>();
  const calendarProps = new Set<string>();
  for (const line of lines) {
    const m = /^([A-Z0-9-]+)((?:;[A-Z0-9-]+=[^:;]+)*):(.*)$/.exec(line);
    if (!m) {
      problems.push(`malformed content line: ${line}`);
      continue;
    }
    const name = m[1] ?? "";
    const value = m[3] ?? "";
    if (name === "BEGIN") {
      stack.push(value);
      props = new Map();
    } else if (name === "END") {
      if (stack.pop() !== value) problems.push(`unbalanced END:${value}`);
      if (value === "VEVENT") {
        for (const p of ["UID", "DTSTAMP", "DTSTART"])
          if (!props.has(p)) problems.push(`VEVENT without ${p}`);
        const start = props.get("DTSTART") ?? "";
        const end = props.get("DTEND") ?? "";
        if (end && end <= start) problems.push(`DTEND not after DTSTART in ${props.get("UID")}`);
      }
    } else if (stack.at(-1) === "VCALENDAR") calendarProps.add(name);
    else props.set(name, value);
    if (/^(DTSTAMP|DTSTART|DTEND)$/.test(name) && !/^\d{8}(T\d{6}Z?)?$/.test(value))
      problems.push(`bad date-time ${line}`);
  }
  if (stack.length) problems.push("unclosed component");
  for (const p of ["VERSION", "PRODID"])
    if (!calendarProps.has(p)) problems.push(`VCALENDAR without ${p}`);
  return problems;
}

describe("RFC 5545", () => {
  it("passes the validator with folded Arabic, escapes, all-day, timed and cancelled events", () => {
    const ics = toICalendar({
      name: "مدرسة; school, events",
      host: "s.school-os",
      timeZone: "America/New_York",
      stamp: "2026-12-09T07:00:00",
      events: [
        {
          id: "a",
          title: "اختبار ".repeat(20),
          start: "2026-12-21",
          end: "2027-01-01",
          allDay: true,
        },
        {
          id: "b",
          title: "Line\nbreak, comma; semi",
          start: "2026-12-10T18:00:00",
          end: "2026-12-10T19:30:00",
          allDay: false,
        },
        {
          id: "c",
          title: "Off",
          start: "2026-12-11",
          end: "2026-12-11",
          allDay: true,
          cancelled: true,
        },
      ],
    });
    expect(rfc5545Problems(ics)).toEqual([]);
  });

  it("catches a broken feed", () => {
    expect(rfc5545Problems("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nEND:VCALENDAR\r\n")).not.toEqual([]);
  });
});
