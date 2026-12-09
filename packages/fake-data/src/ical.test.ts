import { describe, expect, it } from "vitest"

import { fold, toICalendar, toUtc } from "./ical"

describe("toUtc", () => {
  it("handles standard and daylight time in the school's zone", () => {
    expect(toUtc("2026-12-09T08:00:00", "America/New_York")).toBe(
      "20261209T130000Z"
    )
    expect(toUtc("2026-06-09T08:00:00", "America/New_York")).toBe(
      "20260609T120000Z"
    )
  })
})

describe("fold", () => {
  it("folds at 75 octets without splitting an Arabic character", () => {
    const line = "SUMMARY:" + "اختبار ".repeat(20)
    const folded = fold(line).split("\r\n")
    expect(folded.length).toBeGreaterThan(1)
    for (const part of folded)
      expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(75)
    expect(folded.map((p, i) => (i ? p.slice(1) : p)).join("")).toBe(line)
  })
})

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
  })

  it("is valid RFC 5545: CRLF lines, required properties, escaped text", () => {
    expect(ics.endsWith("\r\n")).toBe(true)
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/\n/)
    const lines = ics.split("\r\n")
    expect(lines.slice(0, 3)).toEqual([
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//school-os//calendar//EN",
    ])
    expect(lines.filter((l) => l === "BEGIN:VEVENT")).toHaveLength(2)
    expect(lines.filter((l) => l.startsWith("DTSTAMP:"))).toHaveLength(2)
    expect(lines).toContain("UID:ev-1@cedarhill.example")
    expect(lines).toContain("SUMMARY:Winter break\\; no school")
    expect(lines).toContain("NAME:Cedar Hill\\, school events")
  })

  it("ends all-day events the day after (exclusive) and marks cancellations", () => {
    expect(ics).toContain(
      "DTSTART;VALUE=DATE:20261221\r\nDTEND;VALUE=DATE:20270102"
    )
    expect(ics).toContain("DTSTART:20261210T230000Z")
    expect(ics).toContain("STATUS:CANCELLED")
  })
})
