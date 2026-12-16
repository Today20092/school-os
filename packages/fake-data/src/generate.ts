// Generated people only. Never load real student, parent or staff data (AGENTS.md).
import {
  type AdminPermission,
  starterAccess,
  type Alert,
  type Announcement,
  type Discussion,
  type DiscussionReply,
  type AttendanceRecord,
  type AuditEntry,
  type Feedback,
  type GradingRules,
  type CalendarEvent,
  type Category,
  type CoverGrant,
  type Enrolment,
  type Family,
  type ImportRef,
  type Guardianship,
  type LineItem,
  type Person,
  type Project,
  type Result,
  type Submission,
  type DueDate,
  type School,
  type Section,
  type Quiz,
  type RichText,
  type Rubric,
  type Thread,
  type Unit,
  type WebhookDelivery,
  type WebhookEndpoint,
  hasRole,
  PersonId,
  SectionId,
} from "@school-os/contract";
import { buildAnnouncements } from "./data/announcements.ts";
import { SCHOOL_ID, TODAY, DEMO, Q2, addDays, schoolDays, at, school } from "./data/base.ts";
import { buildEvents } from "./data/calendar.ts";
import { buildConferenceSlots, type ConferenceSlotRecord } from "./data/conferences.ts";
import { buildDiscussions } from "./data/discussions.ts";
import { resultFor } from "./data/gradebook.ts";
import { buildThreads } from "./data/messaging.ts";
import { projects } from "./data/projects.ts";
import { buildQuiz } from "./data/quizzes.ts";
import { buildRubrics } from "./data/rubrics.ts";
import { buildSyllabi, buildUnits } from "./data/units.ts";
import { boys, familyNames, fathers, girls, mothers } from "./names.ts";
import { createRandom } from "./random.ts";

export { DEMO, TODAY } from "./data/base.ts";

// Each module's seed records come from its own builder in data/<name>.ts (ADR 0009).

type StaffSpec = [id: string, given: string, family: string, title: string, role?: AdminPermission];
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
  [DEMO.principal, "Khadija", "Abdullah-Rahman", "Principal", "principal"],
  [DEMO.office, "Dina", "Kamal", "Office manager", "office"],
  [DEMO.billing, "Samir", "Latif", "Bookkeeper", "billing"],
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
    dropLowest: 0,
  }));
}

export function generateDataset(seed = 20261209): Dataset {
  const rnd = createRandom(seed);
  const people: Person[] = [];
  const families: Family[] = [];

  for (const [id, givenName, familyName, title, set] of staffSpecs) {
    people.push({
      id: PersonId.parse(id),
      schoolId: SCHOOL_ID,
      givenName,
      familyName,
      email: `${givenName.split(" ").at(-1)!.toLowerCase()}.${familyName.toLowerCase()}@cedarhill.example`,
      roles: [set ? "admin" : "teacher"],
      access: set ? [starterAccess(set)] : [],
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
      access: [],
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
        access: [],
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
        access: [],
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
    access: [],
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
    access: [],
  };
  people.push(newStudent);
  const assistant: Person = {
    id: DEMO.assistant,
    schoolId: SCHOOL_ID,
    givenName: "Huda",
    familyName: "Karim",
    email: "huda.karim@cedarhill.example",
    roles: ["admin"],
    access: [],
    title: "Teaching assistant",
  };
  people.push(assistant);
  // Staff a staff import added last week, with no role until the principal gives one (issue 284).
  people.push({
    id: DEMO.newStaff,
    schoolId: SCHOOL_ID,
    givenName: "Yusuf",
    familyName: "Nasser",
    email: "yusuf.nasser@cedarhill.example",
    roles: [],
    access: [],
    title: "Teaching assistant",
  });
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

  assistant.access = [
    {
      ...starterAccess("assistant"),
      sectionIds: sections.filter((s) => s.courseName === "Math 7").map((s) => s.id),
    },
  ];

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
        // Seeded work is already out, so students see it and its calendar event; only a teacher's
        // own scheduling hides work (issue 198).
        assignedAt: at(assignedOn < TODAY ? assignedOn : TODAY, 8 * 60),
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
  const {
    discussions,
    discussionReplies,
    lineItem: discussionWork,
  } = buildDiscussions(sections, categories);
  lineItems.push(discussionWork);
  // The classmate's reply hands the graded discussion in.
  for (const r of discussionReplies.filter((x) => x.discussionId === discussions[1]!.id))
    results.push({
      id: `${discussionWork.id}-${r.authorId}`,
      schoolId: SCHOOL_ID,
      lineItemId: discussionWork.id,
      studentId: r.authorId,
      status: "submitted",
      score: null,
      submittedAt: r.createdAt,
      gradedAt: null,
    });
  const quiz = buildQuiz(sections, categories);
  lineItems.push(quiz.lineItem);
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
    dueDates: [],
    attendance,
    threads,
    announcements,
    discussions,
    discussionReplies,
    units: buildUnits(sections, lineItems),
    syllabi: buildSyllabi(sections),
    quizzes: [quiz.quiz],
    rubrics: buildRubrics(sections),
    events,
    conferenceSlots: buildConferenceSlots(),
    projects: staffProjects,
    auditLog: [],
    finalGrades: [],
    gradingRules: {},
    feedback: [],
    alerts: [],
    webhookEndpoints: [],
    webhookDeliveries: [],
    importRefs: [],
    importEdits: {},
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
  /** Students' own due dates, where a teacher gave one (issue 197). */
  dueDates: DueDate[];
  attendance: AttendanceRecord[];
  threads: Thread[];
  announcements: Announcement[];
  discussions: Discussion[];
  discussionReplies: DiscussionReply[];
  /** Each class's units, in order within the class (issue 193). */
  units: Unit[];
  /** Each class's syllabus, once its teacher writes one (issue 202). */
  syllabi: { sectionId: string; body: RichText }[];
  /** Quiz questions, by assignment. Those assignments are handed in as "quiz" (issue 194). */
  quizzes: Quiz[];
  /** Rubrics, by assignment (issue 195). */
  rubrics: Rubric[];
  events: CalendarEvent[];
  conferenceSlots: ConferenceSlotRecord[];
  projects: Project[];
  /** Append-only (ADR 0007). */
  auditLog: AuditEntry[];
  /** A teacher's final grade for one student, class and grading period (issue 203). */
  finalGrades: { sectionId: string; studentId: string; gradingPeriodId: string; percent: number }[];
  /** A class's late and missing rules by section ID, once its teacher sets them (issue 204). */
  gradingRules: Record<string, GradingRules>;
  feedback: Feedback[];
  alerts: Alert[];
  webhookEndpoints: WebhookEndpoint[];
  webhookDeliveries: WebhookDelivery[];
  /** Where imported records came from, so a re-run updates them (#22). */
  importRefs: ImportRef[];
  /** People an import wrote, and whether school-os edited them since: the server's imported_at and updated_at. */
  importEdits: Record<string, "imported" | "edited">;
  /** The day the fake school is "on". Screens treat it as today. */
  today: string;
};
