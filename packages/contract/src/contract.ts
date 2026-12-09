import { oc } from "@orpc/contract"
import * as z from "zod"

import {
  WebhookDelivery,
  WebhookEndpoint,
  WebhookEventType,
  AdminPermission,
  AuditEntry,
  Alert,
  AlertTemplate,
  Announcement,
  AttendanceRecord,
  AttendanceStatus,
  CalendarEvent,
  Category,
  LineItem,
  Person,
  Project,
  ProjectStage,
  Result,
  ResultStatus,
  School,
  Section,
  Thread,
} from "./schemas"

const errors = {
  FORBIDDEN: { message: "You can't see this." },
  NOT_FOUND: { message: "Not found." },
}
const base = oc.errors(errors)
const ByStudent = z.object({ studentId: z.string() })
const BySection = z.object({ sectionId: z.string() })

/** A student's standing in one class this grading period. */
export const ClassGrade = z.object({
  section: Section,
  teacherNames: z.array(z.string()),
  /** Null until the first graded result. Never show a missing grade as 0. */
  percent: z.number().nullable(),
  letter: z.string().nullable(),
  missingCount: z.number().int(),
  /** Most recent graded results, newest first. */
  recent: z.array(z.object({ lineItem: LineItem, result: Result })),
})

export const TodoItem = z.object({
  lineItem: LineItem,
  section: Section,
  result: Result.nullable(),
  /** "overdue" is past due and not turned in. */
  state: z.enum(["overdue", "dueToday", "upcoming", "done"]),
})

export const ThreadWithPeople = Thread.extend({ participants: z.array(Person) })

// 2 MB is about 10,000 rows, well above one school's roll.
const ImportInput = z.object({ csv: z.string().max(2_000_000) })
const Contact = z.string().optional()
export const ImportPreview = z.object({
  rows: z.array(
    z.object({
      line: z.number(),
      student: z.object({
        givenName: z.string(),
        familyName: z.string(),
        gradeLevel: z.number(),
      }),
      guardian: z.object({
        givenName: z.string(),
        familyName: z.string(),
        email: Contact,
        phone: Contact,
      }),
    })
  ),
  problems: z.array(
    z.object({
      line: z.number(),
      level: z.enum(["error", "warning"]),
      code: z.string(),
      detail: z.string().optional(),
    })
  ),
  families: z.array(
    z.object({
      key: z.string(),
      rowLines: z.array(z.number()),
      matchedBy: z.array(z.string()),
    })
  ),
  uncertain: z.array(
    z.object({
      id: z.string(),
      kind: z.enum([
        "sameSurnameNoContact",
        "sharedPhoneDifferentSurnames",
        "possibleDuplicate",
      ]),
      lines: z.array(z.number()),
      familyKeys: z.array(z.string()),
      detail: z.string(),
    })
  ),
})
export const ImportReport = z.object({
  studentsAdded: z.number(),
  guardiansAdded: z.number(),
  familiesAdded: z.number(),
  rowsSkipped: z.array(z.number()),
})

export const contract = {
  core: {
    /** Saves the viewer's language on their account (#25). */
    setLanguage: base
      .input(z.object({ language: z.enum(["en", "ar"]) }))
      .output(z.object({ ok: z.boolean() })),
    /** Grants or removes admin permission sets. Principal only; logged; the last principal can't be removed (#26). */
    setPermissions: base
      .input(
        z.object({
          personId: z.string(),
          permissions: z.array(AdminPermission),
        })
      )
      .output(Person),
    /** Admin staff with their permission sets, and the change log newest first. Principal only. */
    permissions: base.output(
      z.object({ admins: z.array(Person), log: z.array(AuditEntry) })
    ),
    /** Who is signed in, their school, and the students they can see. */
    me: base.output(
      z.object({
        person: Person,
        school: School,
        /** A parent's children, or the student themself. Empty for staff. */
        students: z.array(Person),
        today: z.string(),
      })
    ),
    /** Classes the viewer may see: their own, or one child's. */
    sections: base.input(ByStudent.partial()).output(z.array(Section)),
    roster: base.input(BySection).output(z.array(Person)),
    /** Development only: the people the "view as" switch offers. */
    viewers: base.output(z.array(Person)),
  },
  gradebook: {
    studentGrades: base.input(ByStudent).output(z.array(ClassGrade)),
    section: base.input(BySection).output(
      z.object({
        section: Section,
        categories: z.array(Category),
        lineItems: z.array(LineItem),
        students: z.array(Person),
        results: z.array(Result),
        /** Weighted percent per student ID; null when nothing is graded. */
        averages: z.record(z.string(), z.number().nullable()),
      })
    ),
    setResult: base
      .input(
        z.object({
          lineItemId: z.string(),
          studentId: z.string(),
          score: z.number().min(0).nullable(),
          status: ResultStatus.optional(),
        })
      )
      .output(Result),
    /** A student's grade in each class after each graded piece of work this quarter ("How am I doing"). */
    trend: base.input(ByStudent).output(
      z.array(
        z.object({
          sectionId: z.string(),
          points: z.array(z.object({ date: z.string(), percent: z.number() })),
        })
      )
    ),
    /** "Class at a glance": grade spread, who is falling behind, and the hardest work. */
    glance: base.input(BySection).output(
      z.object({
        section: Section,
        distribution: z.array(
          z.object({ letter: z.string(), count: z.number().int() })
        ),
        struggling: z.array(
          z.object({
            student: Person,
            percent: z.number().nullable(),
            missing: z.number().int(),
          })
        ),
        hardest: z.array(
          z.object({ lineItem: LineItem, averagePercent: z.number() })
        ),
        missingByItem: z.array(
          z.object({ lineItem: LineItem, missing: z.number().int() })
        ),
      })
    ),
  },
  assignments: {
    /** A student's due and overdue work, soonest first. */
    todo: base.input(ByStudent).output(z.array(TodoItem)),
    /** A teacher's work waiting to be graded. */
    toGrade: base.output(
      z.array(
        z.object({
          lineItem: LineItem,
          section: Section,
          waiting: z.number().int(),
        })
      )
    ),
  },
  attendance: {
    forStudent: base.input(ByStudent).output(
      z.object({
        records: z.array(AttendanceRecord),
        /** Days this grading period by status. */
        summary: z.record(AttendanceStatus, z.number().int()),
      })
    ),
    sectionToday: base.input(BySection).output(
      z.object({
        date: z.string(),
        taken: z.boolean(),
        entries: z.array(
          z.object({ student: Person, status: AttendanceStatus.nullable() })
        ),
      })
    ),
    take: base
      .input(
        BySection.extend({
          entries: z.array(
            z.object({ studentId: z.string(), status: AttendanceStatus })
          ),
        })
      )
      .output(z.object({ saved: z.number().int() })),
    /** The office's list of today's absences, unexplained first. */
    absencesToday: base.output(
      z.array(
        z.object({
          record: AttendanceRecord,
          student: Person,
          guardians: z.array(Person),
        })
      )
    ),
  },
  messaging: {
    /** The viewer's conversations, newest first, with everyone in them. */
    threads: base.output(z.array(ThreadWithPeople)),
    send: base
      .input(
        z.object({
          threadId: z.string(),
          body: z.string().trim().min(1).max(5000),
        })
      )
      .output(ThreadWithPeople),
    markRead: base
      .input(z.object({ threadId: z.string() }))
      .output(z.object({ ok: z.boolean() })),
  },
  announcements: {
    list: base.input(ByStudent.partial()).output(z.array(Announcement)),
  },
  calendar: {
    events: base
      .input(
        z.object({
          from: z.string(),
          to: z.string(),
          studentId: z.string().optional(),
        })
      )
      .output(z.array(CalendarEvent)),
    /**
     * An iCal (RFC 5545) feed: "me" is everything the viewer sees plus due dates,
     * "section" is one class, "public" is school-wide events with no student names.
     */
    feed: base
      .input(
        z.object({
          scope: z.enum(["me", "section", "public"]),
          sectionId: z.string().optional(),
        })
      )
      .output(
        z.object({ name: z.string(), filename: z.string(), ics: z.string() })
      ),
  },
  /** Endpoints that receive school events (#34). Principal only. */
  webhooks: {
    list: base.output(
      z.object({
        endpoints: z.array(WebhookEndpoint),
        /** Newest first. */
        deliveries: z.array(WebhookDelivery),
      })
    ),
    /** Refuses an address on the school's own network unless allowPrivate is set. */
    create: base
      .input(
        z.object({
          url: z.url({ protocol: /^https?$/ }),
          events: z.array(WebhookEventType).min(1),
          allowPrivate: z.boolean().default(false),
        })
      )
      .output(z.object({ endpoint: WebhookEndpoint, secret: z.string() })),
    setPaused: base
      .input(z.object({ id: z.string(), paused: z.boolean() }))
      .output(WebhookEndpoint),
    delete: base
      .input(z.object({ id: z.string() }))
      .output(z.object({ ok: z.boolean() })),
    /** Sends a signed test event now. */
    test: base.input(z.object({ id: z.string() })).output(WebhookDelivery),
    /** Sends a logged delivery again, with a fresh timestamp and signature. */
    resend: base
      .input(z.object({ deliveryId: z.string() }))
      .output(WebhookDelivery),
  },
  alerts: {
    /** Who an alert would reach right now. Principal only. */
    audience: base.output(
      z.object({
        families: z.number().int(),
        phones: z.number().int(),
        noMobile: z.number().int(),
        optedOut: z.number().int(),
      })
    ),
    /** Texts every family (or only the sender, for a test) and posts an urgent announcement. */
    send: base
      .input(
        z.object({
          template: AlertTemplate,
          message: z.string().trim().min(1).max(1000),
          test: z.boolean(),
        })
      )
      .output(Alert),
    /** The most recent real alert, so the principal is reminded to send "All clear". */
    latest: base.output(Alert.nullable()),
  },
  projects: {
    /** Every project, for staff only, with the staff who can own or help (#31). */
    list: base.output(
      z.object({
        projects: z.array(Project),
        staff: z.array(Person),
        /** Stage changes and deletions, newest first. */
        log: z.array(AuditEntry),
      })
    ),
    /** Deletes a project; the deletion stays in the log. Owner or principal. */
    delete: base
      .input(z.object({ id: z.string() }))
      .output(z.object({ ok: z.boolean() })),
    create: base
      .input(
        z.object({
          title: z.string().trim().min(1).max(120),
          description: z.string().trim().max(1000).optional(),
          ownerId: z.string(),
          nextStep: z.string().trim().max(200).optional(),
          dueOn: z.string().optional(),
        })
      )
      .output(Project),
    /** Moves a project. "doing" needs a next step and "waiting" needs who or what. Owner, helpers or principal. */
    move: base
      .input(
        z.object({
          id: z.string(),
          stage: ProjectStage,
          nextStep: z.string().trim().max(200).optional(),
          waitingOn: z.string().trim().max(200).optional(),
        })
      )
      .output(Project),
    comment: base
      .input(
        z.object({ id: z.string(), body: z.string().trim().min(1).max(2000) })
      )
      .output(Project),
  },
  exports: {
    /** A bulk OneRoster 1.2 CSV export (file name to contents). Principal only; it sends data outside the school. */
    oneRoster: base
      .input(z.object({ email: z.boolean(), parents: z.boolean() }))
      .output(z.record(z.string(), z.string())),
  },
  imports: {
    /** Reads a students-and-families CSV and proposes families. Changes nothing. */
    preview: base.input(ImportInput).output(ImportPreview),
    /** Adds the students and families. Refuses while any uncertain case has no decision. Sends no messages. */
    commit: base
      .input(
        ImportInput.extend({
          decisions: z.record(
            z.string(),
            z.enum(["join", "separate", "skip", "add"])
          ),
        })
      )
      .output(ImportReport),
  },
}

export type Contract = typeof contract
export type ImportPreview = z.infer<typeof ImportPreview>
export type ImportReport = z.infer<typeof ImportReport>
export type ClassGrade = z.infer<typeof ClassGrade>
export type TodoItem = z.infer<typeof TodoItem>
export type ThreadWithPeople = z.infer<typeof ThreadWithPeople>
