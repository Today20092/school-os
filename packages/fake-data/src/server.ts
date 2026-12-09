import type {
  AttendanceStatus,
  Dataset,
  Person,
  Section,
  WebhookEndpoint,
  WebhookEventType,
} from "@workspace/contract"
import { contract } from "@workspace/contract"
import { implement, ORPCError } from "@orpc/server"

import { DEMO, addDays } from "./generate"
import { letterFor, weightedPercent } from "./grading"
import { applyDecisions, proposeFamilies, readRows } from "./import"
import { smsSegments } from "@workspace/contract"
import { type FeedEvent, toICalendar } from "./ical"
import { buildOneRoster } from "./oneroster"
import { isPrivateEndpoint, webhookHeaders } from "./webhooks"

// shortcut: a fixed host for feed UIDs; the real server uses the school's own domain.
const FEED_HOST = "school-os.example"

// shortcut: delivery outcomes are made up from each guardian's id; the SMS adapter reports real ones (#23).
const outcome = (id: string) => {
  const h = [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 997, 7)
  return h % 41 === 0 ? "optedOut" : h % 53 === 0 ? "failed" : "delivered"
}

/** Every family and the mobile phones an alert would go to. */
function alertReach(db: Dataset) {
  return db.families.map((f) => ({
    id: f.id,
    name: f.name,
    phones: f.guardianIds
      .map((id) => db.people.find((p) => p.id === id))
      .filter((g) => g?.phone)
      .map((g) => ({
        outcome: outcome(g!.id) as "delivered" | "failed" | "optedOut",
      })),
  }))
}

export type FakeContext = { db: Dataset; viewerId: string }

const os = implement(contract).$context<FakeContext>()

// Who may see what (ADR 0007, #26). The real server enforces the same rules.
const isAdmin = (p: Person, ...perms: Person["permissions"]) =>
  p.role === "admin" &&
  (p.permissions.includes("principal") ||
    perms.some((x) => p.permissions.includes(x)))

function viewer({ db, viewerId }: FakeContext) {
  const person = db.people.find((p) => p.id === viewerId)
  if (!person) throw new ORPCError("UNAUTHORIZED")
  return person
}

function childrenOf(db: Dataset, guardianId: string) {
  const ids = new Set(
    db.families
      .filter((f) => f.guardianIds.includes(guardianId))
      .flatMap((f) => f.studentIds)
  )
  return db.people.filter((p) => ids.has(p.id))
}

function teaches(section: Section, personId: string) {
  return section.teacherIds.includes(personId)
}

/** Can this viewer see this student's grades, work and attendance? Billing can't (#26). */
function assertCanSeeStudent(ctx: FakeContext, studentId: string) {
  const me = viewer(ctx)
  const ok =
    (me.role === "student" && me.id === studentId) ||
    (me.role === "parent" &&
      childrenOf(ctx.db, me.id).some((c) => c.id === studentId)) ||
    (me.role === "teacher" &&
      ctx.db.sections.some(
        (s) => teaches(s, me.id) && s.studentIds.includes(studentId)
      )) ||
    isAdmin(me, "office")
  if (!ok) throw new ORPCError("FORBIDDEN")
  return me
}

function sectionFor(
  ctx: FakeContext,
  sectionId: string,
  action: "read" | "grade" | "attendance"
) {
  const me = viewer(ctx)
  const section = ctx.db.sections.find((s) => s.id === sectionId)
  if (!section) throw new ORPCError("NOT_FOUND")
  const ok =
    teaches(section, me.id) ||
    isAdmin(me, ...(action === "grade" ? [] : (["office"] as const)))
  if (!ok) throw new ORPCError("FORBIDDEN")
  return section
}

const personById = (db: Dataset, id: string) =>
  db.people.find((p) => p.id === id)!
const fullName = (p: Person) => `${p.givenName} ${p.familyName}`

function audienceIncludes(
  audience: Dataset["announcements"][number]["audience"],
  students: Person[],
  sectionIds: Set<string>
) {
  if (audience.scope === "school") return true
  if (audience.scope === "grade")
    return students.some((s) => s.gradeLevel === audience.gradeLevel)
  return sectionIds.has(audience.sectionId)
}

const stamp = (ctx: FakeContext) =>
  `${ctx.db.today}T${new Date().toTimeString().slice(0, 8)}`

/**
 * Signs and "sends" one event to an endpoint and logs the delivery (#34).
 * shortcut: nothing leaves the browser; the outcome is made up from the URL
 * (any URL containing "fail" fails). The real sender posts from an outbox and
 * retries with nextRetry() in webhooks.ts.
 */
async function deliver(
  ctx: FakeContext,
  endpoint: WebhookEndpoint,
  event: WebhookEventType,
  data: Record<string, string>,
  test: boolean
) {
  const { db } = ctx
  const at = stamp(ctx)
  const body = JSON.stringify({ type: event, timestamp: at, data })
  const id = `msg_${db.webhookDeliveries.length + 1}_${Date.now().toString(36)}`
  const secret = secrets.get(endpoint.id) ?? ""
  const headers = await webhookHeaders(
    [secret],
    id,
    Math.floor(Date.now() / 1000),
    body
  )
  const failed = endpoint.url.includes("fail")
  const delivery = {
    id,
    schoolId: db.school.id,
    endpointId: endpoint.id,
    event,
    at,
    test,
    status: failed ? ("failed" as const) : ("delivered" as const),
    responseCode: failed ? 500 : 200,
    headers,
    body,
  }
  db.webhookDeliveries.push(delivery)
  return delivery
}
/** Sends an event to every unpaused endpoint subscribed to it. */
async function emit(
  ctx: FakeContext,
  event: WebhookEventType,
  data: Record<string, string>
) {
  for (const endpoint of ctx.db.webhookEndpoints)
    if (!endpoint.paused && endpoint.events.includes(event))
      await deliver(ctx, endpoint, event, data, false)
}
// Secrets stay out of the dataset, as they would stay out of API responses.
const secrets = new Map<string, string>()

function principalOnly(ctx: FakeContext) {
  const me = viewer(ctx)
  if (!isAdmin(me)) throw new ORPCError("FORBIDDEN")
  return me
}

/** Projects are staff work: parents and students never reach them (#31). */
function staffOnly(ctx: FakeContext) {
  const me = viewer(ctx)
  if (me.role !== "teacher" && me.role !== "admin")
    throw new ORPCError("FORBIDDEN")
  return me
}

function editableProject(ctx: FakeContext, id: string) {
  const me = staffOnly(ctx)
  const project = ctx.db.projects.find((p) => p.id === id)
  if (!project) throw new ORPCError("NOT_FOUND")
  const mine = project.ownerId === me.id || project.helperIds.includes(me.id)
  if (!mine && !isAdmin(me)) throw new ORPCError("FORBIDDEN")
  return project
}

/** Calendar events this viewer sees between two dates. */
function eventsFor(
  context: FakeContext,
  from: string,
  to: string,
  studentId?: string
) {
  const { me, students, sectionIds, everything } = reach(context, studentId)
  // Project due dates sit on the staff layer of the calendar (#31); done ones drop off.
  const projectDates =
    me.role === "teacher" || me.role === "admin"
      ? context.db.projects
          .filter((p) => p.dueOn && p.stage !== "done")
          .map((p) => ({
            id: `event-${p.id}`,
            schoolId: p.schoolId,
            title: p.title,
            startsAt: p.dueOn!,
            endsAt: p.dueOn!,
            allDay: true,
            audience: { scope: "school" as const },
            kind: "project" as const,
          }))
      : []
  return [...context.db.events, ...projectDates]
    .filter(
      (e) => e.endsAt.slice(0, 10) >= from && e.startsAt.slice(0, 10) <= to
    )
    .filter(
      (e) =>
        // The office sees school and grade events, not every class test.
        (everything && !studentId && e.audience.scope !== "section") ||
        audienceIncludes(e.audience, students, sectionIds)
    )
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
}

/** Students and sections an announcement or event can reach for this viewer. */
function reach(ctx: FakeContext, studentId?: string) {
  const me = viewer(ctx)
  if (studentId) assertCanSeeStudent(ctx, studentId)
  const students = studentId
    ? [personById(ctx.db, studentId)]
    : me.role === "parent"
      ? childrenOf(ctx.db, me.id)
      : me.role === "student"
        ? [me]
        : []
  const sectionIds = new Set(
    ctx.db.sections
      .filter(
        (s) =>
          teaches(s, me.id) ||
          students.some((st) => s.studentIds.includes(st.id))
      )
      .map((s) => s.id)
  )
  const everything = me.role === "admin"
  return { me, students, sectionIds, everything }
}

function withPeople(db: Dataset, thread: Dataset["threads"][number]) {
  return {
    ...thread,
    participants: thread.participantIds.map((id) => personById(db, id)),
  }
}

/** Only people in a conversation can read or answer it. */
function ownThread(ctx: FakeContext, threadId: string) {
  const me = viewer(ctx)
  const thread = ctx.db.threads.find((t) => t.id === threadId)
  if (!thread) throw new ORPCError("NOT_FOUND")
  if (!thread.participantIds.includes(me.id)) throw new ORPCError("FORBIDDEN")
  return thread
}

export const router = os.router({
  core: {
    setLanguage: os.core.setLanguage.handler(({ context, input }) => {
      viewer(context).language = input.language
      return { ok: true }
    }),
    setPermissions: os.core.setPermissions.handler(({ context, input }) => {
      const me = viewer(context)
      if (!isAdmin(me)) throw new ORPCError("FORBIDDEN")
      const { db } = context
      const person = db.people.find((p) => p.id === input.personId)
      if (!person || person.role !== "admin") throw new ORPCError("NOT_FOUND")
      const after = [...new Set(input.permissions)].sort()
      const principals = db.people.filter(
        (p) => p.role === "admin" && p.permissions.includes("principal")
      )
      if (
        person.permissions.includes("principal") &&
        !after.includes("principal") &&
        principals.length === 1
      )
        throw new ORPCError("BAD_REQUEST", {
          message: "The school needs at least one principal.",
        })
      db.auditLog.push({
        id: `audit-${db.auditLog.length + 1}`,
        schoolId: db.school.id,
        at: stamp(context),
        actorId: me.id,
        action: "permissions.changed",
        subjectId: person.id,
        before: [...person.permissions],
        after,
      })
      // shortcut: the real server also tells the person by email (#26).
      person.permissions = after
      return person
    }),
    permissions: os.core.permissions.handler(({ context }) => {
      if (!isAdmin(viewer(context))) throw new ORPCError("FORBIDDEN")
      const { db } = context
      return {
        admins: db.people.filter((p) => p.role === "admin"),
        log: db.auditLog
          .filter((e) => e.action === "permissions.changed")
          .reverse(),
      }
    }),
    me: os.core.me.handler(({ context }) => {
      const me = viewer(context)
      const students =
        me.role === "parent"
          ? childrenOf(context.db, me.id)
          : me.role === "student"
            ? [me]
            : []
      return {
        person: me,
        school: context.db.school,
        students,
        today: context.db.today,
      }
    }),
    sections: os.core.sections.handler(({ context, input }) => {
      const me = viewer(context)
      if (input.studentId) {
        assertCanSeeStudent(context, input.studentId)
        return context.db.sections.filter((s) =>
          s.studentIds.includes(input.studentId!)
        )
      }
      if (me.role === "admin") return context.db.sections
      return context.db.sections.filter(
        (s) => teaches(s, me.id) || s.studentIds.includes(me.id)
      )
    }),
    roster: os.core.roster.handler(({ context, input }) => {
      const section = sectionFor(context, input.sectionId, "read")
      return section.studentIds.map((id) => personById(context.db, id))
    }),
    viewers: os.core.viewers.handler(({ context }) =>
      Object.values(DEMO).map((id) => personById(context.db, id))
    ),
  },

  gradebook: {
    studentGrades: os.gradebook.studentGrades.handler(({ context, input }) => {
      assertCanSeeStudent(context, input.studentId)
      const { db } = context
      return db.sections
        .filter((s) => s.studentIds.includes(input.studentId))
        .map((section) => {
          const categories = db.categories.filter(
            (c) => c.sectionId === section.id
          )
          const lineItems = db.lineItems.filter(
            (li) => li.sectionId === section.id
          )
          const itemIds = new Set(lineItems.map((li) => li.id))
          const results = db.results.filter(
            (r) => r.studentId === input.studentId && itemIds.has(r.lineItemId)
          )
          const percent = weightedPercent(categories, lineItems, results)
          const recent = results
            .filter((r) => r.gradedAt)
            .sort((a, b) => b.gradedAt!.localeCompare(a.gradedAt!))
            .slice(0, 3)
            .map((result) => ({
              result,
              lineItem: lineItems.find((li) => li.id === result.lineItemId)!,
            }))
          return {
            section,
            teacherNames: section.teacherIds.map((id) =>
              fullName(personById(db, id))
            ),
            percent,
            letter: letterFor(percent, db.school.scoreScale),
            missingCount: results.filter((r) => r.status === "missing").length,
            recent,
          }
        })
    }),
    section: os.gradebook.section.handler(({ context, input }) => {
      const section = sectionFor(context, input.sectionId, "read")
      const { db } = context
      const categories = db.categories.filter((c) => c.sectionId === section.id)
      const lineItems = db.lineItems
        .filter((li) => li.sectionId === section.id)
        .sort((a, b) => a.dueAt.localeCompare(b.dueAt))
      const itemIds = new Set(lineItems.map((li) => li.id))
      const results = db.results.filter((r) => itemIds.has(r.lineItemId))
      const students = section.studentIds
        .map((id) => personById(db, id))
        .sort((a, b) => a.familyName.localeCompare(b.familyName))
      const averages = Object.fromEntries(
        students.map((s) => [
          s.id,
          weightedPercent(
            categories,
            lineItems,
            results.filter((r) => r.studentId === s.id)
          ),
        ])
      )
      return { section, categories, lineItems, students, results, averages }
    }),
    setResult: os.gradebook.setResult.handler(({ context, input }) => {
      const { db } = context
      const item = db.lineItems.find((li) => li.id === input.lineItemId)
      if (!item) throw new ORPCError("NOT_FOUND")
      sectionFor(context, item.sectionId, "grade")
      const now = `${db.today}T${new Date().toTimeString().slice(0, 8)}`
      let result = db.results.find(
        (r) => r.lineItemId === item.id && r.studentId === input.studentId
      )
      if (!result) {
        result = {
          id: `${item.id}-${input.studentId}`,
          schoolId: db.school.id,
          lineItemId: item.id,
          studentId: input.studentId,
          status: "notSubmitted",
          score: null,
          submittedAt: null,
          gradedAt: null,
        }
        db.results.push(result)
      }
      result.score = input.score
      result.status =
        input.status ?? (input.score === null ? result.status : "graded")
      result.gradedAt = input.score === null ? result.gradedAt : now
      return result
    }),
    trend: os.gradebook.trend.handler(({ context, input }) => {
      assertCanSeeStudent(context, input.studentId)
      const { db } = context
      return db.sections
        .filter((s) => s.studentIds.includes(input.studentId))
        .map((section) => {
          const categories = db.categories.filter(
            (c) => c.sectionId === section.id
          )
          const lineItems = db.lineItems.filter(
            (li) => li.sectionId === section.id
          )
          const itemIds = new Set(lineItems.map((li) => li.id))
          const mine = db.results.filter(
            (r) => r.studentId === input.studentId && itemIds.has(r.lineItemId)
          )
          // Missing work counts from its due date; graded work from when it was graded.
          const dateOf = (r: (typeof mine)[number]) =>
            r.status === "missing"
              ? lineItems
                  .find((li) => li.id === r.lineItemId)!
                  .dueAt.slice(0, 10)
              : r.gradedAt?.slice(0, 10)
          const dates = [
            ...new Set(mine.map(dateOf).filter((d): d is string => Boolean(d))),
          ].sort()
          const points = dates.flatMap((date) => {
            const p = weightedPercent(
              categories,
              lineItems,
              mine.filter((r) => (dateOf(r) ?? "9999") <= date)
            )
            return p === null ? [] : [{ date, percent: p }]
          })
          return { sectionId: section.id, points }
        })
    }),
    glance: os.gradebook.glance.handler(({ context, input }) => {
      const section = sectionFor(context, input.sectionId, "read")
      const { db } = context
      const categories = db.categories.filter((c) => c.sectionId === section.id)
      const lineItems = db.lineItems.filter((li) => li.sectionId === section.id)
      const itemIds = new Set(lineItems.map((li) => li.id))
      const results = db.results.filter((r) => itemIds.has(r.lineItemId))
      const perStudent = section.studentIds.map((id) => {
        const mine = results.filter((r) => r.studentId === id)
        return {
          student: personById(db, id),
          percent: weightedPercent(categories, lineItems, mine),
          missing: mine.filter((r) => r.status === "missing").length,
        }
      })
      const distribution = db.school.scoreScale.map(({ label }) => ({
        letter: label,
        count: perStudent.filter(
          (s) => letterFor(s.percent, db.school.scoreScale) === label
        ).length,
      }))
      const struggling = perStudent
        .filter((s) => (s.percent !== null && s.percent < 75) || s.missing >= 2)
        .sort((a, b) => (a.percent ?? 100) - (b.percent ?? 100))
      const hardest = lineItems
        .map((lineItem) => {
          const scored = results.filter(
            (r) => r.lineItemId === lineItem.id && r.score !== null
          )
          const averagePercent =
            scored.length === 0
              ? null
              : (scored.reduce((n, r) => n + r.score!, 0) /
                  scored.length /
                  lineItem.pointsPossible) *
                100
          return { lineItem, averagePercent }
        })
        .filter(
          (x): x is { lineItem: typeof x.lineItem; averagePercent: number } =>
            x.averagePercent !== null
        )
        .sort((a, b) => a.averagePercent - b.averagePercent)
        .slice(0, 3)
        .map((x) => ({ ...x, averagePercent: Math.round(x.averagePercent) }))
      const missingByItem = lineItems
        .map((lineItem) => ({
          lineItem,
          missing: results.filter(
            (r) => r.lineItemId === lineItem.id && r.status === "missing"
          ).length,
        }))
        .filter((x) => x.missing > 0)
        .sort((a, b) => b.missing - a.missing)
      return { section, distribution, struggling, hardest, missingByItem }
    }),
  },

  assignments: {
    todo: os.assignments.todo.handler(({ context, input }) => {
      assertCanSeeStudent(context, input.studentId)
      const { db } = context
      const horizon = addDays(db.today, 14)
      return db.results
        .filter((r) => r.studentId === input.studentId)
        .map((result) => {
          const lineItem = db.lineItems.find(
            (li) => li.id === result.lineItemId
          )!
          const section = db.sections.find((s) => s.id === lineItem.sectionId)!
          const due = lineItem.dueAt.slice(0, 10)
          const turnedIn =
            result.status !== "notSubmitted" && result.status !== "missing"
          const state = turnedIn
            ? "done"
            : due < db.today
              ? "overdue"
              : due === db.today
                ? "dueToday"
                : "upcoming"
          return { lineItem, section, result, state } as const
        })
        .filter((t) =>
          t.state === "overdue"
            ? t.result.status === "missing"
            : t.lineItem.dueAt.slice(0, 10) >= db.today &&
              t.lineItem.dueAt.slice(0, 10) <= horizon
        )
        .sort((a, b) => a.lineItem.dueAt.localeCompare(b.lineItem.dueAt))
    }),
    toGrade: os.assignments.toGrade.handler(({ context }) => {
      const me = viewer(context)
      const { db } = context
      return db.sections
        .filter((s) => teaches(s, me.id))
        .flatMap((section) =>
          db.lineItems
            .filter((li) => li.sectionId === section.id)
            .map((lineItem) => ({
              lineItem,
              section,
              waiting: db.results.filter(
                (r) =>
                  r.lineItemId === lineItem.id &&
                  r.status === "submitted" &&
                  lineItem.dueAt.slice(0, 10) <= db.today
              ).length,
            }))
        )
        .filter((x) => x.waiting > 0)
        .sort((a, b) => a.lineItem.dueAt.localeCompare(b.lineItem.dueAt))
    }),
  },

  attendance: {
    forStudent: os.attendance.forStudent.handler(({ context, input }) => {
      assertCanSeeStudent(context, input.studentId)
      const records = context.db.attendance
        .filter((a) => a.studentId === input.studentId && a.sectionId === null)
        .sort((a, b) => b.date.localeCompare(a.date))
      const summary = {
        present: 0,
        absent: 0,
        tardy: 0,
        excused: 0,
      } satisfies Record<AttendanceStatus, number>
      for (const r of records) summary[r.status]++
      return { records, summary }
    }),
    sectionToday: os.attendance.sectionToday.handler(({ context, input }) => {
      const section = sectionFor(context, input.sectionId, "attendance")
      const { db } = context
      const taken = db.attendance.filter(
        (a) => a.sectionId === section.id && a.date === db.today
      )
      return {
        date: db.today,
        taken: taken.length > 0,
        entries: section.studentIds.map((id) => ({
          student: personById(db, id),
          status: taken.find((a) => a.studentId === id)?.status ?? null,
        })),
      }
    }),
    take: os.attendance.take.handler(async ({ context, input }) => {
      const section = sectionFor(context, input.sectionId, "attendance")
      const { db } = context
      for (const entry of input.entries) {
        if (!section.studentIds.includes(entry.studentId))
          throw new ORPCError("FORBIDDEN")
        const id = `att-${entry.studentId}-${section.id}-${db.today}`
        db.attendance = db.attendance.filter((a) => a.id !== id)
        db.attendance.push({
          id,
          schoolId: db.school.id,
          studentId: entry.studentId,
          date: db.today,
          sectionId: section.id,
          status: entry.status,
        })
      }
      await emit(context, "attendance.recorded", {
        sectionId: section.id,
        date: db.today,
      })
      return { saved: input.entries.length }
    }),
    absencesToday: os.attendance.absencesToday.handler(({ context }) => {
      const me = viewer(context)
      if (!isAdmin(me, "office")) throw new ORPCError("FORBIDDEN")
      const { db } = context
      return db.attendance
        .filter(
          (a) =>
            a.date === db.today &&
            a.sectionId === null &&
            a.status !== "present"
        )
        .map((record) => ({
          record,
          student: personById(db, record.studentId),
          guardians: db.families
            .filter((f) => f.studentIds.includes(record.studentId))
            .flatMap((f) => f.guardianIds.map((id) => personById(db, id))),
        }))
        .sort(
          (a, b) =>
            Number(Boolean(a.record.reason)) - Number(Boolean(b.record.reason))
        )
    }),
  },

  messaging: {
    threads: os.messaging.threads.handler(({ context }) => {
      const me = viewer(context)
      return context.db.threads
        .filter((t) => t.participantIds.includes(me.id))
        .sort((a, b) =>
          b.messages.at(-1)!.sentAt.localeCompare(a.messages.at(-1)!.sentAt)
        )
        .map((t) => withPeople(context.db, t))
    }),
    send: os.messaging.send.handler(({ context, input }) => {
      const me = viewer(context)
      const thread = ownThread(context, input.threadId)
      const sentAt = `${context.db.today}T${new Date().toTimeString().slice(0, 8)}`
      thread.messages.push({
        id: `${thread.id}-m${thread.messages.length}`,
        authorId: me.id,
        body: input.body,
        sentAt,
      })
      thread.readAt[me.id] = sentAt
      return withPeople(context.db, thread)
    }),
    markRead: os.messaging.markRead.handler(({ context, input }) => {
      const me = viewer(context)
      const thread = ownThread(context, input.threadId)
      thread.readAt[me.id] = thread.messages.at(-1)!.sentAt
      return { ok: true }
    }),
  },

  announcements: {
    list: os.announcements.list.handler(({ context, input }) => {
      const { students, sectionIds, everything } = reach(
        context,
        input.studentId
      )
      return context.db.announcements
        .filter(
          (a) =>
            (everything && !input.studentId) ||
            audienceIncludes(a.audience, students, sectionIds)
        )
        .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
    }),
  },

  calendar: {
    events: os.calendar.events.handler(({ context, input }) =>
      eventsFor(context, input.from, input.to, input.studentId)
    ),
    feed: os.calendar.feed.handler(({ context, input }) => {
      const { db } = context
      const me = viewer(context)
      const from = addDays(db.today, -30)
      const to = addDays(db.today, 365)
      const toFeed = (e: Dataset["events"][number]) => ({
        id: e.id,
        title: e.title,
        start: e.startsAt,
        end: e.endsAt,
        allDay: e.allDay,
      })
      const build = (name: string, filename: string, events: FeedEvent[]) => ({
        name,
        filename,
        ics: toICalendar({
          name,
          host: FEED_HOST,
          timeZone: db.school.timeZone,
          stamp: `${db.today}T${new Date().toTimeString().slice(0, 8)}`,
          events,
        }),
      })

      if (input.scope === "public") {
        // shortcut: school-wide events count as public until admins can mark events public (#36).
        const events = db.events.filter(
          (e) =>
            e.audience.scope === "school" &&
            e.endsAt.slice(0, 10) >= from &&
            e.startsAt.slice(0, 10) <= to
        )
        return build(db.school.name, "school-events.ics", events.map(toFeed))
      }

      const { students, sectionIds } = reach(context)
      if (input.scope === "section") {
        const section = db.sections.find((s) => s.id === input.sectionId)
        if (!section) throw new ORPCError("NOT_FOUND")
        if (!sectionIds.has(section.id)) sectionFor(context, section.id, "read")
        const due = db.lineItems
          .filter((li) => li.sectionId === section.id && li.dueAt >= from)
          .map((li) => ({
            id: li.id,
            title: `${li.title} (${section.courseName})`,
            start: li.dueAt,
            end: li.dueAt,
            allDay: false,
          }))
        const events = db.events.filter(
          (e) =>
            e.audience.scope === "section" &&
            e.audience.sectionId === section.id &&
            e.startsAt.slice(0, 10) >= from
        )
        return build(section.courseName, `${section.id}.ics`, [
          ...events.map(toFeed),
          ...due,
        ])
      }

      // A parent's feed names the child on each due date; no grades, no notes.
      const due = db.lineItems
        .filter((li) => sectionIds.has(li.sectionId) && li.dueAt >= from)
        .flatMap((li) => {
          const section = db.sections.find((s) => s.id === li.sectionId)!
          const kids =
            me.role === "parent"
              ? students.filter((st) => section.studentIds.includes(st.id))
              : [null]
          return kids.map((kid) => ({
            id: kid ? `${li.id}-${kid.id}` : li.id,
            title: `${kid ? `${kid.givenName}: ` : ""}${li.title} (${section.courseName})`,
            start: li.dueAt,
            end: li.dueAt,
            allDay: false,
          }))
        })
      return build(
        `${db.school.shortName}: ${fullName(me)}`,
        "my-school-calendar.ics",
        [...eventsFor(context, from, to).map(toFeed), ...due]
      )
    }),
  },

  alerts: {
    audience: os.alerts.audience.handler(({ context }) => {
      if (!isAdmin(viewer(context))) throw new ORPCError("FORBIDDEN")
      const reached = alertReach(context.db)
      return {
        families: reached.length,
        phones: reached.reduce((n, f) => n + f.phones.length, 0),
        noMobile: reached.filter((f) => !f.phones.length).length,
        optedOut: reached.reduce(
          (n, f) => n + f.phones.filter((p) => p.outcome === "optedOut").length,
          0
        ),
      }
    }),
    send: os.alerts.send.handler(async ({ context, input }) => {
      const me = viewer(context)
      if (!isAdmin(me)) throw new ORPCError("FORBIDDEN")
      const { db } = context
      const sentAt = `${db.today}T${new Date().toTimeString().slice(0, 8)}`
      const segments = smsSegments(input.message).segments
      const families = input.test
        ? [
            {
              id: me.id,
              name: me.familyName,
              phones: [{ outcome: "delivered" as const }],
            },
          ]
        : alertReach(db)
      const phones = families.flatMap((f) => f.phones)
      const count = (o: string) => phones.filter((p) => p.outcome === o).length
      const alert = {
        id: `alert-${db.alerts.length + 1}`,
        schoolId: db.school.id,
        senderId: me.id,
        template: input.template,
        message: input.message,
        sentAt,
        test: input.test,
        segments,
        report: {
          sent: phones.length - count("optedOut"),
          delivered: count("delivered"),
          failed: count("failed"),
          optedOut: count("optedOut"),
          noMobile: families.filter((f) => !f.phones.length).length,
          notReached: families
            .filter((f) => !f.phones.some((p) => p.outcome === "delivered"))
            .map((f) => ({
              familyId: f.id,
              name: f.name,
              reason: !f.phones.length
                ? ("noMobile" as const)
                : f.phones.some((p) => p.outcome === "failed")
                  ? ("failed" as const)
                  : ("optedOut" as const),
            })),
        },
      }
      db.alerts.push(alert)
      if (!input.test)
        await emit(context, "alert.sent", {
          alertId: alert.id,
          template: input.template,
        })
      // Families also see it at the top of the app, so a missed text still reaches them.
      if (!input.test)
        db.announcements.push({
          id: `announcement-${alert.id}`,
          schoolId: db.school.id,
          authorId: me.id,
          audience: { scope: "school" },
          title: input.message.split(/[.!?\n]/)[0]!.slice(0, 80),
          body: input.message,
          publishedAt: sentAt,
          urgent: true,
        })
      return alert
    }),
    latest: os.alerts.latest.handler(({ context }) => {
      if (!isAdmin(viewer(context))) throw new ORPCError("FORBIDDEN")
      return context.db.alerts.filter((a) => !a.test).at(-1) ?? null
    }),
  },

  projects: {
    list: os.projects.list.handler(({ context }) => {
      staffOnly(context)
      return {
        projects: context.db.projects,
        staff: context.db.people.filter(
          (p) => p.role === "teacher" || p.role === "admin"
        ),
        log: context.db.auditLog
          .filter((e) => e.action.startsWith("project."))
          .reverse(),
      }
    }),
    delete: os.projects.delete.handler(({ context, input }) => {
      const me = staffOnly(context)
      const { db } = context
      const project = db.projects.find((p) => p.id === input.id)
      if (!project) throw new ORPCError("NOT_FOUND")
      if (project.ownerId !== me.id && !isAdmin(me))
        throw new ORPCError("FORBIDDEN", {
          message: "Only the owner or the principal can delete a project.",
        })
      db.projects.splice(db.projects.indexOf(project), 1)
      db.auditLog.push({
        id: `audit-${db.auditLog.length + 1}`,
        schoolId: db.school.id,
        at: stamp(context),
        actorId: me.id,
        subjectId: project.id,
        action: "project.deleted",
        title: project.title,
      })
      return { ok: true }
    }),
    create: os.projects.create.handler(({ context, input }) => {
      staffOnly(context)
      const { db } = context
      const owner = db.people.find((p) => p.id === input.ownerId)
      if (!owner || (owner.role !== "teacher" && owner.role !== "admin"))
        throw new ORPCError("BAD_REQUEST", {
          message: "The owner must be staff.",
        })
      const project = {
        id: `project-${db.projects.length + 1}-${Date.now().toString(36)}`,
        schoolId: db.school.id,
        title: input.title,
        description: input.description || undefined,
        stage: input.nextStep ? ("doing" as const) : ("idea" as const),
        nextStep: input.nextStep || undefined,
        ownerId: owner.id,
        helperIds: [],
        dueOn: input.dueOn || undefined,
        links: [],
        comments: [],
        changedAt: stamp(context),
      }
      db.projects.push(project)
      return project
    }),
    move: os.projects.move.handler(({ context, input }) => {
      const project = editableProject(context, input.id)
      const nextStep = input.nextStep || project.nextStep
      const waitingOn = input.waitingOn || project.waitingOn
      if (input.stage === "doing" && !nextStep)
        throw new ORPCError("BAD_REQUEST", { message: "Add the next step." })
      if (input.stage === "waiting" && !waitingOn)
        throw new ORPCError("BAD_REQUEST", {
          message: "Say who or what you're waiting on.",
        })
      if (project.stage !== input.stage)
        context.db.auditLog.push({
          id: `audit-${context.db.auditLog.length + 1}`,
          schoolId: context.db.school.id,
          at: stamp(context),
          actorId: viewer(context).id,
          subjectId: project.id,
          action: "project.moved",
          title: project.title,
          from: project.stage,
          to: input.stage,
        })
      Object.assign(project, {
        stage: input.stage,
        nextStep,
        waitingOn: input.stage === "waiting" ? waitingOn : undefined,
        changedAt: stamp(context),
      })
      return project
    }),
    comment: os.projects.comment.handler(({ context, input }) => {
      const me = staffOnly(context)
      const project = context.db.projects.find((p) => p.id === input.id)
      if (!project) throw new ORPCError("NOT_FOUND")
      // Any staff member can comment; editing stays with the owner and helpers.
      project.comments.push({
        authorId: me.id,
        at: stamp(context),
        body: input.body,
      })
      project.changedAt = stamp(context)
      return project
    }),
  },

  webhooks: {
    list: os.webhooks.list.handler(({ context }) => {
      principalOnly(context)
      return {
        endpoints: context.db.webhookEndpoints,
        deliveries: [...context.db.webhookDeliveries].reverse(),
      }
    }),
    create: os.webhooks.create.handler(({ context, input }) => {
      principalOnly(context)
      if (isPrivateEndpoint(input.url) && !input.allowPrivate)
        throw new ORPCError("BAD_REQUEST", {
          message: "That address is on the school's own network.",
        })
      const { db } = context
      const key = crypto.getRandomValues(new Uint8Array(24))
      const secret = `whsec_${btoa(String.fromCharCode(...key))}`
      const endpoint = {
        id: `endpoint-${db.webhookEndpoints.length + 1}-${Date.now().toString(36)}`,
        schoolId: db.school.id,
        url: input.url,
        events: input.events,
        paused: false,
        allowPrivate: input.allowPrivate,
        secretEnd: secret.slice(-4),
        createdAt: stamp(context),
      }
      secrets.set(endpoint.id, secret)
      db.webhookEndpoints.push(endpoint)
      return { endpoint, secret }
    }),
    setPaused: os.webhooks.setPaused.handler(({ context, input }) => {
      principalOnly(context)
      const endpoint = context.db.webhookEndpoints.find(
        (e) => e.id === input.id
      )
      if (!endpoint) throw new ORPCError("NOT_FOUND")
      endpoint.paused = input.paused
      return endpoint
    }),
    delete: os.webhooks.delete.handler(({ context, input }) => {
      principalOnly(context)
      const { db } = context
      const i = db.webhookEndpoints.findIndex((e) => e.id === input.id)
      if (i < 0) throw new ORPCError("NOT_FOUND")
      db.webhookEndpoints.splice(i, 1)
      secrets.delete(input.id)
      return { ok: true }
    }),
    test: os.webhooks.test.handler(({ context, input }) => {
      principalOnly(context)
      const endpoint = context.db.webhookEndpoints.find(
        (e) => e.id === input.id
      )
      if (!endpoint) throw new ORPCError("NOT_FOUND")
      return deliver(
        context,
        endpoint,
        endpoint.events[0],
        { test: "true" },
        true
      )
    }),
    resend: os.webhooks.resend.handler(({ context, input }) => {
      principalOnly(context)
      const { db } = context
      const old = db.webhookDeliveries.find((d) => d.id === input.deliveryId)
      const endpoint = db.webhookEndpoints.find((e) => e.id === old?.endpointId)
      if (!old || !endpoint) throw new ORPCError("NOT_FOUND")
      return deliver(
        context,
        endpoint,
        old.event,
        JSON.parse(old.body).data,
        old.test
      )
    }),
  },

  exports: {
    oneRoster: os.exports.oneRoster.handler(({ context, input }) => {
      if (!isAdmin(viewer(context))) throw new ORPCError("FORBIDDEN")
      // shortcut: the real module also writes this to the disclosure log (ADR 0007) and pushes by SFTP (#35).
      return buildOneRoster(context.db, input)
    }),
  },

  imports: {
    preview: os.imports.preview.handler(({ context, input }) => {
      if (!isAdmin(viewer(context), "office")) throw new ORPCError("FORBIDDEN")
      const { rows, problems } = readRows(input.csv)
      return { rows, problems, ...proposeFamilies(rows, context.db.people) }
    }),
    commit: os.imports.commit.handler(async ({ context, input }) => {
      if (!isAdmin(viewer(context), "office")) throw new ORPCError("FORBIDDEN")
      const { db } = context
      const { rows } = readRows(input.csv)
      const proposal = proposeFamilies(rows, db.people)
      const undecided = proposal.uncertain.filter((u) => !input.decisions[u.id])
      if (undecided.length)
        throw new ORPCError("BAD_REQUEST", {
          message: `${undecided.length} families still need a decision.`,
        })
      const { families, skipLines } = applyDecisions(
        proposal.families,
        proposal.uncertain,
        input.decisions
      )
      const report = {
        studentsAdded: 0,
        guardiansAdded: 0,
        familiesAdded: 0,
        rowsSkipped: [...skipLines].sort((a, b) => a - b),
      }
      const stamp = Date.now().toString(36)
      for (const fam of families) {
        const famRows = rows.filter(
          (r) => fam.rowLines.includes(r.line) && !skipLines.has(r.line)
        )
        if (!famRows.length) continue
        const guardianIds: string[] = []
        const studentIds: string[] = []
        for (const r of famRows) {
          const id = `import-${stamp}-${r.line}`
          db.people.push({
            id: `${id}-s`,
            schoolId: db.school.id,
            givenName: r.student.givenName,
            familyName: r.student.familyName,
            gradeLevel: r.student.gradeLevel,
            role: "student",
            permissions: [],
          })
          studentIds.push(`${id}-s`)
          report.studentsAdded++
          // One guardian record per person: the same email or phone is the same guardian.
          const g = r.guardian
          const same = famRows.find(
            (o) =>
              o.line < r.line &&
              ((g.email && o.guardian.email === g.email) ||
                (g.phone && o.guardian.phone === g.phone)) &&
              o.guardian.givenName === g.givenName
          )
          if (!g.givenName || same) continue
          db.people.push({
            id: `${id}-g`,
            schoolId: db.school.id,
            givenName: g.givenName,
            familyName: g.familyName,
            email: g.email,
            phone: g.phone,
            role: "parent",
            permissions: [],
          })
          guardianIds.push(`${id}-g`)
          report.guardiansAdded++
        }
        db.families.push({
          id: `family-${stamp}-${fam.key}`,
          schoolId: db.school.id,
          name: `${famRows[0]!.guardian.familyName || famRows[0]!.student.familyName} family`,
          guardianIds,
          studentIds,
        })
        report.familiesAdded++
        for (const studentId of studentIds)
          await emit(context, "student.enrolled", { studentId })
      }
      return report
    }),
  },
})

export type FakeRouter = typeof router
