// Generated people only. Never load real student, parent or staff data (AGENTS.md).
import { DEFAULT_PRINT_SETTINGS, type RichText, type School, PersonId } from "@school-os/contract";

export const SCHOOL_ID = "school-cedar-hill";
/** The day the fake school is "on": a Wednesday in quarter 2. */
export const TODAY = "2026-12-09";

/** Fixed IDs the "view as" switch and the tests rely on. */
export const DEMO = {
  parent: PersonId.parse("guardian-demo-1"),
  studentK5: PersonId.parse("student-demo-k5"),
  student612: PersonId.parse("student-demo-7"),
  studentHigh: PersonId.parse("student-demo-10"),
  teacher: PersonId.parse("staff-math"),
  homeroomTeacher: PersonId.parse("staff-homeroom-2"),
  // Teaches 4th grade and has a child in it (issue 119).
  teacherParent: PersonId.parse("staff-homeroom-4"),
  principal: PersonId.parse("staff-principal"),
  office: PersonId.parse("staff-office"),
  billing: PersonId.parse("staff-billing"),
  // Added by a staff import; the principal hasn't given them a role yet (issue 284).
  newStaff: PersonId.parse("staff-new"),
  // A teaching assistant in one class, Math 7 (issue 383).
  assistant: PersonId.parse("staff-assistant"),
};

export const Q2 = {
  id: "q2",
  name: "Quarter 2",
  startsOn: "2026-10-26",
  endsOn: "2027-01-15",
};

export function addDays(date: string, days: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const holidays = new Set(["2026-11-25", "2026-11-26", "2026-11-27"]);
export function schoolDays(from: string, to: string) {
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const w = weekday(d);
    if (w !== 0 && w !== 6 && !holidays.has(d)) days.push(d);
  }
  return days;
}
export const at = (date: string, minutes: number) =>
  `${date}T${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}:00`;

export const school: School = {
  id: SCHOOL_ID,
  name: "Cedar Hill Academy",
  shortName: "Cedar Hill",
  accentHue: 165,
  print: DEFAULT_PRINT_SETTINGS,
  staffAlerts: true,
  quietHours: { kind: "off" },
  schoolHours: { from: "08:00", to: "15:30" },
  timeZone: "America/New_York",
  languages: ["en", "ar"],
  defaultLanguage: "en",
  billingTool: { name: "FACTS", url: "https://www.factsmgt.com/" },
  scoreScale: [
    { label: "A", min: 90 },
    { label: "B", min: 80 },
    { label: "C", min: 70 },
    { label: "D", min: 60 },
    { label: "F", min: 0 },
  ],
  gradingPeriods: [
    {
      id: "q1",
      name: "Quarter 1",
      startsOn: "2026-08-12",
      endsOn: "2026-10-23",
    },
    Q2,
  ],
};

/** One editor paragraph per string; **word** turns bold. */
export function doc(...paragraphs: string[]): RichText {
  return {
    type: "doc",
    content: paragraphs.map((text) => ({
      type: "paragraph",
      content: text
        .split(/\*\*(.+?)\*\*/)
        .flatMap((part, i) =>
          part
            ? [
                i % 2
                  ? { type: "text", text: part, marks: [{ type: "bold" }] }
                  : { type: "text", text: part },
              ]
            : [],
        ),
    })),
  };
}
