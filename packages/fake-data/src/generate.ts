// Generated people only. Never load real student, parent or staff data (AGENTS.md).
import type {
  Alert,
  Announcement,
  Discussion,
  DiscussionReply,
  RichText,
  AttendanceRecord,
  AuditEntry,
  Feedback,
  CalendarEvent,
  Category,
  CoverGrant,
  Enrolment,
  Family,
  Guardianship,
  LineItem,
  Person,
  Project,
  Result,
  Submission,
  School,
  Section,
  Thread,
  WebhookDelivery,
  WebhookEndpoint,
} from "@school-os/contract";
import { hasRole, PersonId, SectionId } from "@school-os/contract";

import { boys, familyNames, fathers, girls, mothers } from "./names.ts";
import { createRandom, type Random } from "./random.ts";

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
};

const Q2 = {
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
function schoolDays(from: string, to: string) {
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const w = weekday(d);
    if (w !== 0 && w !== 6 && !holidays.has(d)) days.push(d);
  }
  return days;
}
const at = (date: string, minutes: number) =>
  `${date}T${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}:00`;

const school: School = {
  id: SCHOOL_ID,
  name: "Cedar Hill Academy",
  shortName: "Cedar Hill",
  accentHue: 165,
  timeZone: "America/New_York",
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

type StaffSpec = [
  id: string,
  given: string,
  family: string,
  title: string,
  permissions?: Person["permissions"],
];
const staffSpecs: StaffSpec[] = [
  ["staff-homeroom-0", "Hana", "Saleh", "Kindergarten teacher"],
  ["staff-homeroom-1", "Grace", "Okafor", "1st grade teacher"],
  [DEMO.homeroomTeacher, "Leila", "Barakat", "2nd grade teacher"],
  ["staff-homeroom-3", "Asma", "Qureshi", "3rd grade teacher"],
  ["staff-homeroom-4", "Daniel", "Toure", "4th grade teacher"],
  ["staff-homeroom-5", "Rania", "Hamdan", "5th grade teacher"],
  ["staff-islamic", "Ustadh Bilal", "Rashid", "Islamic Studies teacher"],
  ["staff-arabic", "Ustadha Mona", "Fadel", "Arabic teacher"],
  ["staff-quran", "Sheikh Idris", "Diallo", "Qur'an teacher"],
  [DEMO.teacher, "Sara", "Mansour", "Math teacher"],
  ["staff-science", "Imran", "Siddiqui", "Science teacher"],
  ["staff-english", "Elif", "Yilmaz", "English teacher"],
  ["staff-social", "James", "Whitaker", "Social Studies teacher"],
  [DEMO.principal, "Khadija", "Abdullah-Rahman", "Principal", ["principal"]],
  [DEMO.office, "Dina", "Kamal", "Office manager", ["office"]],
  [DEMO.billing, "Samir", "Latif", "Bookkeeper", ["billing"]],
];

type SectionSpec = {
  course: string;
  subject: string;
  grades: number[];
  teacher: string;
};
function sectionSpecs(): SectionSpec[] {
  const specs: SectionSpec[] = [];
  const gradeName = (g: number) => (g === 0 ? "K" : String(g));
  for (let g = 0; g <= 5; g++) {
    const homeroom = `staff-homeroom-${g}`;
    specs.push(
      {
        course: `Reading & Writing ${gradeName(g)}`,
        subject: "english",
        grades: [g],
        teacher: homeroom,
      },
      {
        course: `Math ${gradeName(g)}`,
        subject: "math",
        grades: [g],
        teacher: homeroom,
      },
      {
        course: `Islamic Studies ${gradeName(g)}`,
        subject: "islamic",
        grades: [g],
        teacher: "staff-islamic",
      },
      {
        course: `Arabic ${gradeName(g)}`,
        subject: "arabic",
        grades: [g],
        teacher: "staff-arabic",
      },
      {
        course: `Qur'an ${gradeName(g)}`,
        subject: "quran",
        grades: [g],
        teacher: "staff-quran",
      },
    );
  }
  for (let g = 6; g <= 8; g++) {
    specs.push(
      {
        course: `Math ${g}`,
        subject: "math",
        grades: [g],
        teacher: DEMO.teacher,
      },
      {
        course: `Science ${g}`,
        subject: "science",
        grades: [g],
        teacher: "staff-science",
      },
      {
        course: `English ${g}`,
        subject: "english",
        grades: [g],
        teacher: "staff-english",
      },
      {
        course: `Social Studies ${g}`,
        subject: "social",
        grades: [g],
        teacher: "staff-social",
      },
      {
        course: `Islamic Studies ${g}`,
        subject: "islamic",
        grades: [g],
        teacher: "staff-islamic",
      },
      {
        course: `Arabic ${g}`,
        subject: "arabic",
        grades: [g],
        teacher: "staff-arabic",
      },
    );
  }
  specs.push(
    {
      course: "Algebra I",
      subject: "math",
      grades: [9],
      teacher: DEMO.teacher,
    },
    {
      course: "Geometry",
      subject: "math",
      grades: [10],
      teacher: DEMO.teacher,
    },
    {
      course: "Algebra II",
      subject: "math",
      grades: [11, 12],
      teacher: DEMO.teacher,
    },
    {
      course: "Biology",
      subject: "science",
      grades: [9, 10],
      teacher: "staff-science",
    },
    {
      course: "Chemistry",
      subject: "science",
      grades: [11, 12],
      teacher: "staff-science",
    },
    {
      course: "English 9–10",
      subject: "english",
      grades: [9, 10],
      teacher: "staff-english",
    },
    {
      course: "English 11–12",
      subject: "english",
      grades: [11, 12],
      teacher: "staff-english",
    },
    {
      course: "World History",
      subject: "social",
      grades: [9, 10],
      teacher: "staff-social",
    },
    {
      course: "US Government",
      subject: "social",
      grades: [11, 12],
      teacher: "staff-social",
    },
    {
      course: "Islamic Studies 9–12",
      subject: "islamic",
      grades: [9, 10, 11, 12],
      teacher: "staff-islamic",
    },
    {
      course: "Arabic 9–12",
      subject: "arabic",
      grades: [9, 10, 11, 12],
      teacher: "staff-arabic",
    },
    {
      course: "Qur'an 9–12",
      subject: "quran",
      grades: [9, 10, 11, 12],
      teacher: "staff-quran",
    },
  );
  return specs;
}

const topics: Record<string, string[]> = {
  math: [
    "Fractions",
    "Ratios",
    "Linear equations",
    "Graphing",
    "Word problems",
    "Exponents",
    "Geometry basics",
  ],
  science: [
    "Cells",
    "Forces and motion",
    "The water cycle",
    "Chemical reactions",
    "Ecosystems",
    "Energy",
  ],
  english: [
    "Reading log",
    "Persuasive paragraph",
    "Vocabulary",
    "Book report",
    "Grammar: commas",
    "Poetry",
  ],
  social: [
    "Map skills",
    "Ancient civilizations",
    "The Constitution",
    "Trade routes",
    "Current events",
  ],
  islamic: [
    "Pillars of Islam",
    "Seerah: early life",
    "Manners (adab)",
    "Wudu and salah",
    "Stories of the prophets",
  ],
  arabic: [
    "Letters and sounds",
    "Vocabulary: family",
    "Reading passage",
    "Writing practice",
    "Verbs in the present",
  ],
  quran: [
    "Memorisation: Juz 'Amma",
    "Tajweed rules",
    "Revision",
    "Recitation check",
    "Meaning of short surahs",
  ],
};

function categoriesFor(section: Section): Category[] {
  const young = section.gradeLevel <= 5;
  const parts: [string, number][] = young
    ? [
        ["Classwork", 0.5],
        ["Homework", 0.2],
        ["Assessments", 0.3],
      ]
    : [
        ["Homework", 0.3],
        ["Quizzes", 0.3],
        ["Tests", 0.4],
      ];
  return parts.map(([name, weight], i) => ({
    id: `${section.id}-cat-${i}`,
    schoolId: SCHOOL_ID,
    sectionId: section.id,
    name,
    weight,
  }));
}

export function generateDataset(seed = 20261209): Dataset {
  const rnd = createRandom(seed);
  const people: Person[] = [];
  const families: Family[] = [];

  for (const [id, givenName, familyName, title, permissions = []] of staffSpecs) {
    const isAdmin = permissions.length > 0;
    people.push({
      id: PersonId.parse(id),
      schoolId: SCHOOL_ID,
      givenName,
      familyName,
      email: `${givenName.split(" ").at(-1)!.toLowerCase()}.${familyName.toLowerCase()}@cedarhill.example`,
      roles: [isAdmin ? "admin" : "teacher"],
      permissions,
      title,
    });
  }

  // Families first, then the children in them, so siblings share a surname.
  const surnames = [...familyNames];
  const takeSurname = () => surnames.splice(rnd.int(0, surnames.length - 1), 1)[0]!;
  const familyPlans: { grades: number[]; id?: string; guardianId?: string }[] = [
    { grades: [2, 7, 10], id: "family-demo", guardianId: DEMO.parent },
    { grades: [0, 4, 8, 11] },
    { grades: [1, 3, 6] },
    { grades: [5, 9, 12] },
  ];
  const perGrade = [5, 5, 4, 5, 5, 4, 5, 5, 4, 4, 4, 4, 3];
  const remaining = perGrade.map(
    (n, g) => n - familyPlans.filter((f) => f.grades.includes(g)).length,
  );
  const pool = remaining.flatMap((n, g) => Array.from({ length: Math.max(0, n) }, () => g));
  while (pool.length > 0) {
    const size = pool.length >= 2 && rnd.chance(0.35) ? 2 : 1;
    const grades = Array.from(
      { length: size },
      () => pool.splice(rnd.int(0, pool.length - 1), 1)[0]!,
    );
    familyPlans.push({ grades });
  }

  let studentCount = 0;
  let guardianCount = 0;
  const demoStudentIds = [DEMO.studentK5, DEMO.student612, DEMO.studentHigh];
  familyPlans.forEach((plan, fi) => {
    const [familyName, familyArabic] =
      fi === 0 ? (["Haddad-Al-Rashidi", "حداد الراشدي"] as const) : takeSurname();
    const familyId = plan.id ?? `family-${fi}`;
    const guardianIds: PersonId[] = [];
    const twoParents = fi === 0 || rnd.chance(0.75);
    const mother = rnd.pick(mothers);
    guardianIds.push(PersonId.parse(plan.guardianId ?? `guardian-${++guardianCount}`));
    people.push({
      id: guardianIds[0]!,
      schoolId: SCHOOL_ID,
      givenName: fi === 0 ? "Nadia" : mother,
      familyName,
      email: `${(fi === 0 ? "nadia" : mother).toLowerCase()}.${familyName.toLowerCase()}@example.com`,
      phone: `(813) 555-01${String(guardianCount % 100).padStart(2, "0")}`,
      roles: ["parent"],
      permissions: [],
    });
    if (twoParents) {
      const father = fi === 0 ? "Samir" : rnd.pick(fathers);
      const id = PersonId.parse(`guardian-${++guardianCount}`);
      guardianIds.push(id);
      people.push({
        id,
        schoolId: SCHOOL_ID,
        givenName: father,
        familyName,
        email: `${father.toLowerCase()}.${familyName.toLowerCase()}@example.com`,
        phone: `(813) 555-01${String(guardianCount % 100).padStart(2, "0")}`,
        roles: ["parent"],
        permissions: [],
      });
    }
    const studentIds = plan.grades.map((gradeLevel, i) => {
      const girl = rnd.chance(0.5);
      const [givenName, arabicGiven] =
        fi === 0
          ? (
              [
                ["Maryam", "مريم"],
                ["Abdur-Rahman", "عبد الرحمن"],
                ["Layla", "ليلى"],
              ] as const
            )[i]!
          : rnd.pick(girl ? girls : boys);
      const id = fi === 0 ? demoStudentIds[i]! : PersonId.parse(`student-${++studentCount}`);
      people.push({
        id,
        schoolId: SCHOOL_ID,
        givenName,
        familyName,
        arabicName: `${arabicGiven} ${familyArabic}`,
        arabicGivenName: arabicGiven,
        email:
          gradeLevel >= 3
            ? `${givenName.toLowerCase()}.${familyName.toLowerCase()}@students.cedarhill.example`
            : undefined,
        roles: ["student"],
        gradeLevel,
        permissions: [],
      });
      return id;
    });
    families.push({
      id: familyId,
      schoolId: SCHOOL_ID,
      name: `${familyName} family`,
      guardianIds,
      studentIds,
    });
  });

  // A teacher whose child is in her own class: one account, both roles (issue 119, docs/privacy.md).
  const teacherParent = people.find((p) => p.id === DEMO.teacherParent)!;
  teacherParent.roles.push("parent");
  families[1]!.guardianIds.push(teacherParent.id);

  // A child whose parents live apart: a second family record with the other parent.
  const shared = families[5]!;
  const otherParent: Person = {
    id: PersonId.parse(`guardian-${++guardianCount}`),
    schoolId: SCHOOL_ID,
    givenName: "Waleed",
    familyName: "Nasser",
    email: "waleed.nasser@example.com",
    phone: "(813) 555-0199",
    roles: ["parent"],
    permissions: [],
  };
  people.push(otherParent);
  families.push({
    id: "family-second-home",
    schoolId: SCHOOL_ID,
    name: "Nasser family",
    guardianIds: [otherParent.id],
    studentIds: [shared.studentIds[0]!],
  });

  // A student who joined last week: no grades yet.
  const newStudent: Person = {
    id: PersonId.parse("student-new"),
    schoolId: SCHOOL_ID,
    givenName: "Inaya",
    familyName: "Wahid",
    arabicName: "عناية وحيد",
    arabicGivenName: "عناية",
    email: "inaya.wahid@students.cedarhill.example",
    roles: ["student"],
    gradeLevel: 7,
    permissions: [],
  };
  people.push(newStudent);
  families.push({
    id: "family-new",
    schoolId: SCHOOL_ID,
    name: "Wahid family",
    guardianIds: [],
    studentIds: [newStudent.id],
  });
  const joinedOn = "2026-12-03";

  const students = people.filter((p) => hasRole(p, "student"));

  // Sections, with each teacher's classes in back-to-back periods.
  const periodOf = new Map<string, number>();
  const sections: Section[] = sectionSpecs().map((spec, i) => {
    const period = periodOf.get(spec.teacher) ?? 0;
    periodOf.set(spec.teacher, period + 1);
    const startsAt = 8 * 60 + (period % 7) * 55;
    const k5Special = spec.grades[0]! <= 5 && ["islamic", "arabic", "quran"].includes(spec.subject);
    return {
      id: SectionId.parse(`section-${i}`),
      schoolId: SCHOOL_ID,
      courseName: spec.course,
      subject: spec.subject,
      gradeLevel: spec.grades[0]!,
      teacherIds: [PersonId.parse(spec.teacher)],
      studentIds: students.filter((s) => spec.grades.includes(s.gradeLevel!)).map((s) => s.id),
      room: spec.grades[0]! <= 5 ? `Room ${101 + spec.grades[0]!}` : `Room ${201 + (i % 12)}`,
      startsAt,
      endsAt: startsAt + 50,
      days: k5Special ? [1, 3, 5] : [1, 2, 3, 4, 5],
    };
  });

  // Some students do better than others; a few miss more work.
  const skill = new Map<string, number>();
  const missRate = new Map<string, number>();
  for (const s of students) {
    skill.set(s.id, Math.min(0.99, Math.max(0.5, 0.86 + rnd.normal() * 0.06)));
    missRate.set(s.id, rnd.chance(0.12) ? 0.2 : 0.03);
  }
  skill.set(DEMO.studentK5, 0.95);
  skill.set(DEMO.student612, 0.85);
  missRate.set(DEMO.studentK5, 0);
  missRate.set(DEMO.studentHigh, 0.02);
  missRate.set(DEMO.student612, 0.07);
  skill.set(DEMO.studentHigh, 0.88);

  const categories: Category[] = [];
  const lineItems: LineItem[] = [];
  const results: Result[] = [];
  const q2Days = schoolDays(Q2.startsOn, addDays(TODAY, 9));
  for (const section of sections) {
    const cats = categoriesFor(section);
    categories.push(...cats);
    const topicList = topics[section.subject]!;
    let n = 0;
    for (let d = rnd.int(0, 2); d < q2Days.length; d += rnd.int(2, 4)) {
      const assignedOn = q2Days[d]!;
      const dueOn = q2Days[Math.min(d + rnd.int(2, 4), q2Days.length - 1)]!;
      n++;
      const category = n % 6 === 0 ? cats[2]! : n % 3 === 0 ? cats[1]! : cats[0]!;
      const topic = topicList[n % topicList.length]!;
      const kind: LineItem["kind"] =
        category.name === "Tests" || category.name === "Assessments"
          ? "test"
          : category.name === "Quizzes"
            ? "quiz"
            : category.name === "Homework"
              ? "homework"
              : "classwork";
      const pointsPossible = kind === "test" ? 100 : kind === "quiz" ? 20 : 10;
      const item: LineItem = {
        id: `${section.id}-item-${n}`,
        schoolId: SCHOOL_ID,
        sectionId: section.id,
        categoryId: category.id,
        gradingPeriodId: Q2.id,
        title: topic,
        kind,
        description:
          kind === "test" ? `Covers everything since the last test. Bring a pencil.` : undefined,
        assignedAt: at(assignedOn, 8 * 60),
        dueAt: at(dueOn, 23 * 60 + 59),
        pointsPossible,
        source: "assignments",
      };
      lineItems.push(item);
      for (const studentId of section.studentIds) {
        if (studentId === newStudent.id && dueOn < TODAY) continue; // nothing graded yet
        results.push(
          resultFor(rnd, item, studentId, dueOn, skill.get(studentId)!, missRate.get(studentId)!),
        );
      }
    }
  }

  // Attendance: the daily register for every school day so far this quarter.
  const attendance: AttendanceRecord[] = [];
  const pastDays = schoolDays(Q2.startsOn, addDays(TODAY, -1));
  for (const s of students) {
    for (const date of pastDays) {
      if (s.id === newStudent.id && date < joinedOn) continue;
      const roll = rnd.next();
      const status =
        roll < 0.03 ? "absent" : roll < 0.05 ? "tardy" : roll < 0.06 ? "excused" : "present";
      attendance.push({
        id: `att-${s.id}-${date}`,
        schoolId: SCHOOL_ID,
        studentId: s.id,
        date,
        sectionId: null,
        status,
        reason:
          status === "excused"
            ? rnd.pick(["Doctor appointment", "Family travel", "Sick"])
            : undefined,
      });
    }
  }
  // Today: a few absences, some unexplained, so the office list and the parent alert have work.
  const absentToday: [string, AttendanceRecord["status"], string | undefined][] = [
    [DEMO.studentK5, "absent", undefined],
    [students[8]!.id, "absent", undefined],
    [students[15]!.id, "excused", "Dentist, back after lunch"],
    [students[22]!.id, "absent", "Parent called: family trip"],
    [students[30]!.id, "tardy", undefined],
  ];
  for (const s of students) {
    const today = absentToday.find(([id]) => id === s.id);
    attendance.push({
      id: `att-${s.id}-${TODAY}`,
      schoolId: SCHOOL_ID,
      studentId: s.id,
      date: TODAY,
      sectionId: null,
      status: today?.[1] ?? "present",
      reason: today?.[2],
    });
  }
  // The demo teacher has taken attendance in her first two classes today.
  for (const section of sections.filter((s) => s.teacherIds.includes(DEMO.teacher)).slice(0, 2)) {
    for (const studentId of section.studentIds) {
      const daily = attendance.find((a) => a.studentId === studentId && a.date === TODAY)!;
      attendance.push({
        ...daily,
        id: `att-${studentId}-${section.id}-${TODAY}`,
        sectionId: section.id,
      });
    }
  }

  // Every guardian sees and hears about every child in their household, except the second home's
  // parent: a court order limits pickup and records, and only the office reads the note.
  const limited = (id: string) => id === otherParent.id;
  const guardianships: Guardianship[] = families.flatMap((f) =>
    f.guardianIds.flatMap((guardianId) =>
      f.studentIds.map((studentId) => ({
        id: `guardianship-${guardianId}-${studentId}`,
        schoolId: SCHOOL_ID,
        guardianId,
        studentId,
        seesGrades: !limited(guardianId),
        receivesNotices: true,
        canPickUp: !limited(guardianId),
        separateHousehold: limited(guardianId),
        ...(limited(guardianId) && {
          custodyNote:
            "Court order on file: no pickup, no school records. The office keeps the copy.",
        }),
      })),
    ),
  );
  const threads = buildThreads(sections, families);
  const announcements = buildAnnouncements(sections);
  const { discussions, discussionReplies } = buildDiscussions(sections);
  const staffProjects = projects();
  const events = buildEvents(sections, lineItems, staffProjects);

  // Everyone joined at the start of the year; one student in the demo teacher's first class moved away.
  const moved = sections.find((s) => s.teacherIds.includes(DEMO.teacher))!;
  const enrolments: Enrolment[] = sections.flatMap((s) =>
    s.studentIds.map((studentId) => ({
      id: `enr-${s.id}-${studentId}`,
      schoolId: school.id,
      sectionId: s.id,
      studentId,
      startsOn: school.gradingPeriods[0]!.startsOn,
      endsOn: s === moved && studentId === s.studentIds.at(-1) ? "2026-11-20" : null,
    })),
  );

  return {
    school,
    people,
    families,
    guardianships,
    sections,
    enrolments,
    coverGrants: [],
    categories,
    lineItems,
    results,
    submissions: results.flatMap((r) =>
      r.submittedAt
        ? [
            {
              lineItemId: r.lineItemId,
              studentId: r.studentId,
              text: "My answers are below. I showed my working for each one.",
              attachments: [],
              submittedAt: r.submittedAt,
            },
          ]
        : [],
    ),
    attendance,
    threads,
    announcements,
    discussions,
    discussionReplies,
    events,
    projects: staffProjects,
    auditLog: [],
    feedback: [],
    alerts: [],
    webhookEndpoints: [],
    webhookDeliveries: [],
    today: TODAY,
  };
}

/** The new-model school (WIP port). Later ports add projects, alerts and the rest. */
export type Dataset = {
  school: School;
  people: Person[];
  families: Family[];
  guardianships: Guardianship[];
  sections: Section[];
  enrolments: Enrolment[];
  coverGrants: CoverGrant[];
  categories: Category[];
  lineItems: LineItem[];
  results: Result[];
  /** What students handed in online: one for each seeded result that was turned in (issue 128). */
  submissions: Submission[];
  attendance: AttendanceRecord[];
  threads: Thread[];
  announcements: Announcement[];
  discussions: Discussion[];
  discussionReplies: DiscussionReply[];
  events: CalendarEvent[];
  projects: Project[];
  /** Append-only (ADR 0007). */
  auditLog: AuditEntry[];
  feedback: Feedback[];
  alerts: Alert[];
  webhookEndpoints: WebhookEndpoint[];
  webhookDeliveries: WebhookDelivery[];
  /** The day the fake school is "on". Screens treat it as today. */
  today: string;
};

function resultFor(
  rnd: Random,
  item: LineItem,
  studentId: PersonId,
  dueOn: string,
  skill: number,
  missRate: number,
): Result {
  const base = {
    id: `${item.id}-${studentId}`,
    schoolId: SCHOOL_ID,
    lineItemId: item.id,
    studentId,
    submittedAt: null,
    gradedAt: null,
  };
  const daysPast = (Date.parse(TODAY) - Date.parse(dueOn)) / 86_400_000;
  if (daysPast < 0) {
    return rnd.chance(0.15)
      ? {
          ...base,
          status: "submitted",
          score: null,
          submittedAt: at(TODAY, 7 * 60),
        }
      : { ...base, status: "notSubmitted", score: null };
  }
  const score = Math.round(
    Math.min(1, Math.max(0.3, skill + rnd.normal() * 0.07)) * item.pointsPossible,
  );
  const submittedAt = at(dueOn, 20 * 60);
  if (daysPast <= 2) {
    if (rnd.chance(missRate)) return { ...base, status: "missing", score: null };
    return rnd.chance(0.8)
      ? { ...base, status: "submitted", score: null, submittedAt }
      : {
          ...base,
          status: "graded",
          score,
          submittedAt,
          gradedAt: at(TODAY, 8 * 60),
        };
  }
  const roll = rnd.next();
  if (roll < missRate) return { ...base, status: "missing", score: null };
  if (roll < missRate + 0.01) return { ...base, status: "excused", score: null };
  const gradedAt = at(addDays(dueOn, 2), 16 * 60);
  if (roll < missRate + 0.05)
    return {
      ...base,
      status: "late",
      score: Math.round(score * 0.9),
      submittedAt: at(addDays(dueOn, 1), 9 * 60),
      gradedAt,
    };
  return {
    ...base,
    status: "graded",
    score,
    submittedAt,
    gradedAt,
    comment: score / item.pointsPossible > 0.95 && rnd.chance(0.3) ? "Excellent work!" : undefined,
  };
}

/** Each line is [author, text, sent at]. */
type Lines = [PersonId, string, string][];

function buildThreads(sections: Section[], families: Family[]): Thread[] {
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

/** One editor paragraph per string; **word** turns bold. */
function doc(...paragraphs: string[]): RichText {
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

function buildDiscussions(sections: Section[]) {
  const algebra = sections.find((s) => s.courseName === "Algebra I")!;
  const discussion: Discussion = {
    id: "disc-algebra-real-life",
    schoolId: SCHOOL_ID,
    sectionId: algebra.id,
    authorId: algebra.teacherIds[0]!,
    title: "Where do you see linear equations outside school?",
    prompt: doc(
      "Think of one place in your own life where a quantity changes at a **steady rate**: a phone plan, saving money, a car trip.",
      "Write the equation, say what each letter means, and explain what the slope tells you. Reply to at least one classmate.",
    ),
    minWords: 60,
    createdAt: "2026-12-07T08:15:00",
  };
  const replies: [number, string, string[]][] = [
    [
      0,
      "2026-12-07T19:02:00",
      [
        "My phone plan costs $15 a month plus $2 for every gigabyte over the limit. So the cost is c = 2g + 15, where g is the extra gigabytes and c is the bill.",
        "The slope is 2, which means every extra gigabyte adds two dollars. The 15 is the y-intercept: what I pay even if I use nothing extra. I never noticed that my bill was a straight line until this unit.",
      ],
    ],
    [
      1,
      "2026-12-08T16:40:00",
      [
        "I am saving for a bike. I already have $40 and I save $12 every week from helping at my uncle's shop, so s = 12w + 40.",
        "The slope of 12 is how fast my savings grow each week. If the bike costs $220 I can solve 220 = 12w + 40 and get w = 15, so about fifteen weeks. That is before winter break next year, inshallah.",
      ],
    ],
  ];
  const discussionReplies = replies.map(([n, postedAt, text], i): DiscussionReply => ({
    id: `disc-reply-${i + 1}`,
    schoolId: SCHOOL_ID,
    discussionId: discussion.id,
    authorId: algebra.studentIds[n]!,
    body: doc(...text),
    attachments:
      i === 0 ? [{ name: "phone-bill-graph.png", size: 48213, mimeType: "image/png" }] : [],
    createdAt: postedAt,
  }));
  return { discussions: [discussion], discussionReplies };
}

function buildAnnouncements(sections: Section[]): Announcement[] {
  const algebra = sections.find((s) => s.courseName === "Algebra I")!;
  const a = (
    id: string,
    authorId: PersonId,
    audience: Announcement["audience"],
    title: string,
    body: string,
    publishedAt: string,
    urgent = false,
  ): Announcement => ({
    id,
    schoolId: SCHOOL_ID,
    authorId,
    audience,
    title,
    body,
    publishedAt,
    urgent,
  });
  return [
    a(
      "ann-conferences",
      DEMO.principal,
      { scope: "school" },
      "Parent–teacher conferences this Friday",
      "Sign up for a 15-minute slot with each teacher. Conferences run 1–6 pm on Friday, December 11.",
      "2026-12-07T10:00:00",
    ),
    a(
      "ann-trip",
      PersonId.parse("staff-social"),
      { scope: "grade", gradeLevel: 7 },
      "7th grade museum trip: permission slips due Monday",
      "The trip is on Tuesday, December 15. Please sign the slip in the backpack and send it back by Monday.",
      "2026-12-08T12:30:00",
    ),
    a(
      "ann-winter-break",
      DEMO.principal,
      { scope: "school" },
      "Winter break: December 21 to January 1",
      "School closes at noon on Friday, December 18. Classes start again on Monday, January 4.",
      "2026-12-02T09:00:00",
    ),
    a(
      "ann-quiz-moved",
      DEMO.teacher,
      { scope: "section", sectionId: algebra.id },
      "Algebra I quiz moved to Friday",
      "We need one more day on graphing, so the quiz is now on Friday.",
      "2026-12-09T07:45:00",
    ),
    a(
      "ann-storm",
      DEMO.principal,
      { scope: "school" },
      "Early dismissal: storm warning",
      "School closed at 12:30 pm on November 18 because of the storm warning. All students went home safely.",
      "2026-11-18T10:15:00",
      true,
    ),
  ];
}

function buildEvents(
  sections: Section[],
  lineItems: LineItem[],
  staffProjects: Project[],
): CalendarEvent[] {
  const e = (
    id: string,
    title: string,
    startsAt: string,
    endsAt: string,
    kind: CalendarEvent["kind"],
    audience: CalendarEvent["audience"] = { scope: "school" },
    allDay = false,
  ): CalendarEvent => ({
    id,
    schoolId: SCHOOL_ID,
    title,
    startsAt,
    endsAt,
    allDay,
    audience,
    kind,
  });
  // Every piece of work is on the calendar on its due date; tests get a morning slot.
  const tests = lineItems.map((li): CalendarEvent => {
    const day = li.dueAt.slice(0, 10);
    const course = sections.find((s) => s.id === li.sectionId)!.courseName;
    const audience = { scope: "section", sectionId: li.sectionId } as const;
    const event =
      li.kind === "test"
        ? e(
            `event-${li.id}`,
            `${course} test`,
            `${day}T09:00:00`,
            `${day}T10:00:00`,
            "exam",
            audience,
          )
        : e(
            `due-${li.id}`,
            `${course} ${li.kind}: ${li.title}`,
            `${day}T00:00:00`,
            `${day}T23:59:00`,
            "due",
            audience,
            true,
          );
    return { ...event, workKind: li.kind };
  });
  return [
    e(
      "event-conferences",
      "Parent–teacher conferences",
      "2026-12-11T13:00:00",
      "2026-12-11T18:00:00",
      "meeting",
    ),
    e(
      "event-quran",
      "Qur'an recitation competition",
      "2026-12-12T10:00:00",
      "2026-12-12T13:00:00",
      "event",
    ),
    e("event-trip", "7th grade museum trip", "2026-12-15T08:30:00", "2026-12-15T14:30:00", "trip", {
      scope: "grade",
      gradeLevel: 7,
    }),
    e("event-science-fair", "Science fair", "2026-12-17T09:00:00", "2026-12-17T12:00:00", "event"),
    e("event-noon", "Noon dismissal", "2026-12-18T12:00:00", "2026-12-18T12:00:00", "event"),
    e(
      "event-break",
      "Winter break",
      "2026-12-21T00:00:00",
      "2027-01-01T23:59:00",
      "holiday",
      { scope: "school" },
      true,
    ),
    ...tests,
    // Staff project due dates; the calendar shows them to staff only (#31).
    ...staffProjects
      .filter((p) => p.dueOn && p.stage !== "done")
      .map((p) =>
        e(
          `due-${p.id}`,
          p.title,
          `${p.dueOn}T00:00:00`,
          `${p.dueOn}T23:59:00`,
          "project",
          { scope: "school" },
          true,
        ),
      ),
  ];
}

/** Staff projects in every stage; the accreditation one has gone stale. Staff work only (#31). */
function projects(): Project[] {
  const p = (
    id: string,
    title: string,
    stage: Project["stage"],
    ownerId: PersonId,
    changedDaysAgo: number,
    extra: Partial<Project> = {},
  ): Project => ({
    id,
    schoolId: SCHOOL_ID,
    title,
    stage,
    ownerId,
    helperIds: [],
    links: [],
    comments: [],
    changedAt: `${addDays(TODAY, -changedDaysAgo)}T09:00:00`,
    labels: [],
    position: 0,
    ...extra,
  });
  const list = [
    p("project-winter-concert", "Winter concert", "doing", DEMO.principal, 2, {
      nextStep: "Confirm the hall booking",
      helperIds: [DEMO.homeroomTeacher, DEMO.office],
      dueOn: addDays(TODAY, 9),
      description: "Grades K–5 sing; families invited.",
      labels: ["event"],
      comments: [
        {
          authorId: DEMO.homeroomTeacher,
          at: `${addDays(TODAY, -2)}T15:10:00`,
          body: "Grade 2 has their song ready.",
        },
      ],
    }),
    p("project-science-fair", "Science fair", "idea", DEMO.teacher, 5, {
      description: "A spring fair for grades 6–12.",
      labels: ["event"],
    }),
    p("project-field-trip", "Grade 7 museum trip", "waiting", DEMO.teacher, 6, {
      waitingOn: "The museum to confirm the date",
      dueOn: addDays(TODAY, 30),
      labels: ["event"],
    }),
    p("project-accreditation", "Accreditation self-study", "doing", DEMO.principal, 20, {
      nextStep: "Draft the curriculum section",
      helperIds: [DEMO.teacher],
      dueOn: addDays(TODAY, 60),
      labels: ["admin"],
      links: [{ label: "Self-study draft", url: "https://example.com/self-study" }],
    }),
    p("project-fundraiser", "Book fair fundraiser", "done", DEMO.office, 12, {
      labels: ["fundraising"],
    }),
    p("project-open-house-flyers", "Print open house flyers", "doing", DEMO.office, 1, {
      nextStep: "Send the file to the printer",
      helperIds: [DEMO.teacher],
      dueOn: addDays(TODAY, -2),
      labels: ["event", "urgent"],
    }),
    p("project-quran-judges", "Choose Quran competition judges", "idea", DEMO.homeroomTeacher, 3, {
      labels: ["event"],
    }),
    p("project-masjid-hall", "Reserve the masjid hall", "waiting", DEMO.office, 4, {
      waitingOn: "The masjid board's reply",
      dueOn: addDays(TODAY, 5),
      labels: ["facilities", "urgent"],
    }),
    p("project-library-move", "Move the library", "idea", DEMO.principal, 8, {
      labels: ["facilities"],
    }),
    p("project-math-night", "Family math night", "doing", DEMO.teacher, 3, {
      nextStep: "Pick three games for each grade band",
      dueOn: addDays(TODAY, 14),
    }),
  ];
  // Positions follow list order within each stage.
  return list.map((x) => ({
    ...x,
    position: list.filter((y) => y.stage === x.stage).indexOf(x),
  }));
}
