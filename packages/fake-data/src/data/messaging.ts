// Generated people only. Never load real student, parent or staff data (AGENTS.md).
import { type Family, type Section, type Thread, PersonId, SectionId } from "@school-os/contract";
import { SCHOOL_ID, DEMO } from "./base.ts";

/** Each line is [author, text, sent at]. */
type Lines = [PersonId, string, string][];

export function buildThreads(sections: Section[], families: Family[]): Thread[] {
  const course = (name: string) => sections.find((s) => s.courseName === name)!;
  const math7 = course("Math 7");
  const geometry = course("Geometry");
  const thread = (
    id: string,
    subject: string,
    participants: PersonId[],
    studentId: PersonId | undefined,
    sectionId: SectionId | undefined,
    messages: Lines,
    readAt: Record<string, string>,
    extra: Pick<Thread, "starredBy" | "archivedBy"> = { starredBy: [], archivedBy: [] },
  ): Thread => ({
    id,
    schoolId: SCHOOL_ID,
    subject,
    participantIds: participants,
    studentId,
    sectionId,
    messages: messages.map(([authorId, body, sentAt], i) => ({
      id: `${id}-m${i}`,
      authorId,
      body,
      sentAt,
    })),
    readAt,
    ...extra,
  });

  // A few everyday conversations with families in the demo teacher's other classes.
  const everyday: [course: string, subject: string, lines: string[]][] = [
    [
      "Math 6",
      "Missed homework this week",
      [
        "Hi, my child was ill on Tuesday and missed the homework. Could they hand it in on Monday?",
        "Of course. Monday is fine, and I hope they feel better soon.",
        "Thank you, that's very kind.",
      ],
    ],
    [
      "Math 8",
      "Question about the field trip",
      [
        "Is there anything my child needs to bring for the trip on Thursday?",
        "A packed lunch, a water bottle and a coat. We'll be back by 3.",
      ],
    ],
    [
      "Algebra I",
      "Pick-up time on Friday",
      ["We have an appointment on Friday. Could I collect my child at 1:30?"],
    ],
  ];
  const everydayThreads = everyday.map(([name, subject, lines], i) => {
    const section = course(name);
    const family = families.find((f) =>
      f.studentIds.some((id) => section.studentIds.includes(id) && f.guardianIds.length > 0),
    )!;
    const studentId = family.studentIds.find((id) => section.studentIds.includes(id))!;
    const parent = family.guardianIds[0]!;
    const day = `2026-12-0${7 - i}`;
    const messages: Lines = lines.map((body, j) => [
      j % 2 === 0 ? parent : DEMO.teacher,
      body,
      `${day}T${String(8 + j).padStart(2, "0")}:15:00`,
    ]);
    const last = messages.at(-1)!;
    return thread(
      `thread-everyday-${i}`,
      subject,
      [...family.guardianIds, DEMO.teacher],
      studentId,
      section.id,
      messages,
      { [parent]: last[2], ...(last[0] === DEMO.teacher && { [DEMO.teacher]: last[2] }) },
      { starredBy: i === 0 ? [DEMO.teacher] : [], archivedBy: [] },
    );
  });

  return [
    thread(
      "thread-missing-work",
      `${math7.courseName}: two missing assignments`,
      [DEMO.parent, DEMO.teacher],
      DEMO.student612,
      math7.id,
      [
        [
          DEMO.teacher,
          "Assalamu alaikum, Abdur-Rahman has two homework assignments missing this week. He can still turn them in by Friday for full credit.",
          "2026-12-08T15:42:00",
        ],
      ],
      { [DEMO.teacher]: "2026-12-08T15:42:00" },
    ),
    thread(
      "thread-geometry",
      "Geometry project question",
      [DEMO.parent, DEMO.teacher],
      DEMO.studentHigh,
      geometry.id,
      [
        [
          DEMO.parent,
          "Is the geometry project due before or after the break?",
          "2026-12-03T19:10:00",
        ],
        [
          DEMO.teacher,
          "Before the break: Friday the 18th. Layla has already started, so she is in good shape.",
          "2026-12-04T07:55:00",
        ],
      ],
      {
        [DEMO.parent]: "2026-12-04T08:30:00",
        [DEMO.teacher]: "2026-12-04T07:55:00",
      },
      { starredBy: [DEMO.parent], archivedBy: [] },
    ),
    thread(
      "thread-office-absence",
      "Maryam absent today",
      [DEMO.parent, DEMO.office],
      DEMO.studentK5,
      undefined,
      [
        [
          DEMO.office,
          "Maryam was marked absent this morning. Please reply with the reason so we can update the register.",
          "2026-12-09T09:05:00",
        ],
      ],
      { [DEMO.office]: "2026-12-09T09:05:00" },
    ),
    thread(
      "thread-teacher-1",
      "Algebra II test retake",
      [PersonId.parse("guardian-7"), DEMO.teacher],
      undefined,
      course("Algebra II").id,
      [
        [
          PersonId.parse("guardian-7"),
          "Can my son retake the unit test? He was sick that week.",
          "2026-12-09T07:20:00",
        ],
      ],
      {},
    ),
    thread(
      "thread-teacher-2",
      `${geometry.courseName}: calculator`,
      [PersonId.parse("guardian-12"), DEMO.teacher],
      undefined,
      geometry.id,
      [
        [PersonId.parse("guardian-12"), "Which calculator should we buy?", "2026-12-01T18:00:00"],
        [
          DEMO.teacher,
          "Any scientific calculator works. No graphing calculator needed this year.",
          "2026-12-02T08:10:00",
        ],
      ],
      {
        "guardian-12": "2026-12-02T09:00:00",
        [DEMO.teacher]: "2026-12-02T08:10:00",
      },
      { starredBy: [], archivedBy: [DEMO.teacher] },
    ),
    // Written in Arabic, so the screen shows right-to-left text inside an English page.
    thread(
      "thread-principal-arabic",
      "موعد اجتماع أولياء الأمور",
      [PersonId.parse("guardian-3"), DEMO.principal],
      undefined,
      undefined,
      [
        [
          PersonId.parse("guardian-3"),
          "السلام عليكم، هل يمكن تغيير موعد اجتماع أولياء الأمور إلى يوم الخميس؟",
          "2026-12-08T18:30:00",
        ],
      ],
      {},
    ),
    ...everydayThreads,
  ];
}
