// RFC 5545 calendar feeds (#36), shared by the fake school and the server.

export type FeedEvent = {
  /** school-os record id; with the host it makes a UID that never changes, so edits replace the event. */
  id: string;
  title: string;
  /** School-local time, "2026-12-09T08:00:00", or a date for all-day events. */
  start: string;
  end: string;
  allDay: boolean;
  cancelled?: boolean;
};

/** Converts a school-local wall time to UTC, "20261209T130000Z", using the IANA zone. */
export function toUtc(local: string, timeZone: string) {
  const [d = "", t = "00:00:00"] = local.split("T");
  const [y = Number.NaN, mo = Number.NaN, da] = d.split("-").map(Number);
  const [h, mi, s = 0] = t.split(":").map(Number);
  const guess = Date.UTC(y, mo - 1, da, h, mi, s);
  // The zone's offset at that moment: format the guess in the zone and compare.
  const offset = (at: number) => {
    const parts = new Map(
      new Intl.DateTimeFormat("en-US", {
        timeZone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
        .formatToParts(at)
        .map((p) => [p.type, Number(p.value)]),
    );
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.get(type) ?? 0;
    return (
      Date.UTC(
        part("year"),
        part("month") - 1,
        part("day"),
        part("hour"),
        part("minute"),
        part("second"),
      ) - at
    );
  };
  const utc = guess - offset(guess - offset(guess));
  return new Date(utc)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

const escape = (v: string) =>
  v.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** RFC 5545 3.1: lines longer than 75 octets fold with CRLF and a space, never inside a UTF-8 character. */
export function fold(line: string) {
  const out: string[] = [];
  let current = "";
  let octets = 0;
  for (const ch of line) {
    const size = new TextEncoder().encode(ch).length;
    const limit = out.length ? 74 : 75;
    if (octets + size > limit) {
      out.push(current);
      current = "";
      octets = 0;
    }
    current += ch;
    octets += size;
  }
  out.push(current);
  return out.join("\r\n ");
}

const nextDay = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

/** Builds an RFC 5545 calendar (with RFC 7986 NAME and REFRESH-INTERVAL). */
export function toICalendar({
  name,
  host,
  timeZone,
  stamp,
  events,
}: {
  name: string;
  host: string;
  timeZone: string;
  /** When the feed was made, school-local. */
  stamp: string;
  events: FeedEvent[];
}) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//school-os//calendar//EN",
    "CALSCALE:GREGORIAN",
    `NAME:${escape(name)}`,
    `X-WR-CALNAME:${escape(name)}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
  ];
  const dtstamp = toUtc(stamp, timeZone);
  for (const e of events) {
    lines.push("BEGIN:VEVENT", `UID:${e.id}@${host}`, `DTSTAMP:${dtstamp}`);
    if (e.allDay) {
      const first = e.start.slice(0, 10);
      // DTEND is exclusive for dates: a one-day event ends the next day.
      const last = nextDay(e.end.slice(0, 10));
      lines.push(
        `DTSTART;VALUE=DATE:${first.replace(/-/g, "")}`,
        `DTEND;VALUE=DATE:${last.replace(/-/g, "")}`,
      );
    } else {
      lines.push(`DTSTART:${toUtc(e.start, timeZone)}`, `DTEND:${toUtc(e.end, timeZone)}`);
    }
    lines.push(`SUMMARY:${escape(e.title)}`);
    if (e.cancelled) lines.push("STATUS:CANCELLED");
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
