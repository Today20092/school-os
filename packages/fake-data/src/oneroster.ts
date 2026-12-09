import type { Dataset, Person } from "@workspace/contract"

// shortcut: the export lives with the fake server until the real server exists (#6); it becomes the OneRoster export module then (#35).

/** OneRoster 1.2 CSV binding: column order matters and names are case-sensitive. */
export const ONEROSTER_COLUMNS = {
  orgs: [
    "sourcedId",
    "status",
    "dateLastModified",
    "name",
    "type",
    "identifier",
    "parentSourcedId",
  ],
  academicSessions: [
    "sourcedId",
    "status",
    "dateLastModified",
    "title",
    "type",
    "startDate",
    "endDate",
    "parentSourcedId",
    "schoolYear",
  ],
  courses: [
    "sourcedId",
    "status",
    "dateLastModified",
    "schoolYearSourcedId",
    "title",
    "courseCode",
    "grades",
    "orgSourcedId",
    "subjects",
    "subjectCodes",
  ],
  classes: [
    "sourcedId",
    "status",
    "dateLastModified",
    "title",
    "grades",
    "courseSourcedId",
    "classCode",
    "classType",
    "location",
    "schoolSourcedId",
    "termSourcedIds",
    "subjects",
    "subjectCodes",
    "periods",
  ],
  users: [
    "sourcedId",
    "status",
    "dateLastModified",
    "enabledUser",
    "username",
    "userIds",
    "givenName",
    "familyName",
    "middleName",
    "identifier",
    "email",
    "sms",
    "phone",
    "agentSourcedIds",
    "grades",
    "password",
    "userMasterIdentifier",
    "preferredGivenName",
    "preferredMiddleName",
    "preferredFamilyName",
    "primaryOrgSourcedId",
    "pronouns",
  ],
  roles: [
    "sourcedId",
    "status",
    "dateLastModified",
    "userSourcedId",
    "roleType",
    "role",
    "beginDate",
    "endDate",
    "orgSourcedId",
    "userProfileSourcedId",
  ],
  enrollments: [
    "sourcedId",
    "status",
    "dateLastModified",
    "classSourcedId",
    "schoolSourcedId",
    "userSourcedId",
    "role",
    "primary",
    "beginDate",
    "endDate",
  ],
} as const

/** Every file the manifest must name; the ones we don't send are "absent". */
const MANIFEST_FILES = [
  "academicSessions",
  "categories",
  "classes",
  "classResources",
  "courses",
  "courseResources",
  "demographics",
  "enrollments",
  "lineItemLearningObjectiveIds",
  "lineItems",
  "lineItemScoreScales",
  "orgs",
  "resources",
  "resultLearningObjectiveIds",
  "results",
  "resultScoreScales",
  "roles",
  "scoreScales",
  "userProfiles",
  "userResources",
  "users",
]

type File = keyof typeof ONEROSTER_COLUMNS
type Row<F extends File> = Partial<
  Record<(typeof ONEROSTER_COLUMNS)[F][number], string>
>

const cell = (v = "") => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
function csv<F extends File>(file: F, rows: Row<F>[]) {
  const cols = ONEROSTER_COLUMNS[file]
  return (
    [
      cols.join(","),
      ...rows.map((r) => cols.map((c) => cell(r[c as keyof Row<F>])).join(",")),
    ].join("\r\n") + "\r\n"
  )
}

/** CEDS grade codes used by OneRoster: KG, 01 … 12. */
const grade = (level?: number) =>
  level === undefined ? "" : level === 0 ? "KG" : String(level).padStart(2, "0")
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")

export type OneRosterOptions = {
  /** Most tools need email to sign people in. On by default. */
  email: boolean
  /** Parents and the student-to-parent links. Off by default (#35, ADR 0007). */
  parents: boolean
}

/**
 * A bulk OneRoster 1.2 export of the school's rostering data: the eight files a
 * tool like Clever needs. Never demographics; office and billing staff stay out.
 */
export function buildOneRoster(
  db: Dataset,
  options: OneRosterOptions
): Record<string, string> {
  const school = db.school
  const periods = school.gradingPeriods
  const yearId = `year-${periods.at(-1)!.endsOn.slice(0, 4)}`
  const year = {
    id: yearId,
    start: periods[0]!.startsOn,
    end: periods.at(-1)!.endsOn,
    schoolYear: periods.at(-1)!.endsOn.slice(0, 4),
  }

  const sectionPeople = new Set(
    db.sections.flatMap((s) => [...s.studentIds, ...s.teacherIds])
  )
  const role = (p: Person) =>
    p.role === "admin"
      ? p.permissions.includes("principal")
        ? "principal"
        : null
      : p.role
  const people = db.people.filter((p) => {
    const r = role(p)
    if (!r) return false
    if (r === "parent") return options.parents
    return r === "principal" || sectionPeople.has(p.id)
  })
  const ids = new Set(people.map((p) => p.id))
  const guardiansOf = (studentId: string) =>
    db.families
      .filter((f) => f.studentIds.includes(studentId))
      .flatMap((f) => f.guardianIds)
      .filter((g) => ids.has(g))

  const courses = new Map<
    string,
    { title: string; grades: Set<string>; subject: string }
  >()
  for (const s of db.sections) {
    const key = `course-${slug(s.courseName)}`
    const c = courses.get(key) ?? {
      title: s.courseName,
      grades: new Set(),
      subject: s.subject,
    }
    c.grades.add(grade(s.gradeLevel))
    courses.set(key, c)
  }

  return {
    "manifest.csv":
      [
        "propertyName,value",
        "manifest.version,1.0",
        "oneroster.version,1.2",
        ...MANIFEST_FILES.map(
          (f) => `file.${f},${f in ONEROSTER_COLUMNS ? "bulk" : "absent"}`
        ),
        "source.systemName,school-os",
      ].join("\r\n") + "\r\n",
    "orgs.csv": csv("orgs", [
      { sourcedId: school.id, name: school.name, type: "school" },
    ]),
    "academicSessions.csv": csv("academicSessions", [
      {
        sourcedId: year.id,
        title: `${year.schoolYear} school year`,
        type: "schoolYear",
        startDate: year.start,
        endDate: year.end,
        schoolYear: year.schoolYear,
      },
      ...periods.map((p) => ({
        sourcedId: p.id,
        title: p.name,
        type: "gradingPeriod",
        startDate: p.startsOn,
        endDate: p.endsOn,
        parentSourcedId: year.id,
        schoolYear: year.schoolYear,
      })),
    ]),
    "courses.csv": csv(
      "courses",
      [...courses].map(([id, c]) => ({
        sourcedId: id,
        schoolYearSourcedId: year.id,
        title: c.title,
        grades: [...c.grades].join(","),
        orgSourcedId: school.id,
        subjects: c.subject,
      }))
    ),
    "classes.csv": csv(
      "classes",
      db.sections.map((s) => ({
        sourcedId: s.id,
        title: s.courseName,
        grades: grade(s.gradeLevel),
        courseSourcedId: `course-${slug(s.courseName)}`,
        classType: "scheduled",
        location: s.room,
        schoolSourcedId: school.id,
        termSourcedIds: year.id,
        subjects: s.subject,
      }))
    ),
    "users.csv": csv(
      "users",
      people.map((p) => ({
        sourcedId: p.id,
        enabledUser: "true",
        username: (options.email && p.email) || p.id,
        givenName: p.givenName,
        familyName: p.familyName,
        email: options.email ? p.email : undefined,
        agentSourcedIds:
          p.role === "student" ? guardiansOf(p.id).join(",") : undefined,
        grades: grade(p.gradeLevel),
        primaryOrgSourcedId: school.id,
      }))
    ),
    "roles.csv": csv(
      "roles",
      people.map((p) => ({
        sourcedId: `role-${p.id}`,
        userSourcedId: p.id,
        roleType: "primary",
        role: role(p)!,
        orgSourcedId: school.id,
      }))
    ),
    "enrollments.csv": csv(
      "enrollments",
      db.sections.flatMap((s) => [
        ...s.teacherIds
          .filter((id) => ids.has(id))
          .map((id) => ({
            sourcedId: `${s.id}-${id}`,
            classSourcedId: s.id,
            schoolSourcedId: school.id,
            userSourcedId: id,
            role: "teacher",
          })),
        ...s.studentIds
          .filter((id) => ids.has(id))
          .map((id) => ({
            sourcedId: `${s.id}-${id}`,
            classSourcedId: s.id,
            schoolSourcedId: school.id,
            userSourcedId: id,
            role: "student",
          })),
      ])
    ),
  }
}
