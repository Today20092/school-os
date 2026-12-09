import { verifyWebhook } from "./webhooks"
import { Dataset } from "@workspace/contract"
import { describe, expect, it } from "vitest"

import { createRouterClient } from "@orpc/server"

import { DEMO, createFakeClient, generateDataset, router } from "./index"

const as = (viewerId: string) =>
  createFakeClient(() => viewerId, { latencyMs: 0 })

describe("generateDataset", () => {
  it("matches the contract schema and is the same every run", () => {
    const data = generateDataset()
    expect(() => Dataset.parse(data)).not.toThrow()
    expect(JSON.stringify(generateDataset())).toBe(JSON.stringify(data))
  })

  it("puts a school ID on every record", () => {
    const data = generateDataset()
    const records = [
      ...data.people,
      ...data.families,
      ...data.sections,
      ...data.lineItems,
      ...data.results,
      ...data.attendance,
    ]
    expect(records.every((r) => r.schoolId === data.school.id)).toBe(true)
  })
})

describe("fake server permissions", () => {
  it("lets a parent see only their own children", async () => {
    const parent = as(DEMO.parent)
    const me = await parent.core.me()
    expect(me.students.map((s) => s.id).sort()).toEqual(
      [DEMO.student612, DEMO.studentHigh, DEMO.studentK5].sort()
    )
    await expect(
      parent.gradebook.studentGrades({ studentId: "student-new" })
    ).rejects.toThrow()
  })

  it("keeps grades from the billing permission", async () => {
    await expect(
      as(DEMO.billing).gradebook.studentGrades({ studentId: DEMO.student612 })
    ).rejects.toThrow()
  })

  it("lets the office see grades but not change them", async () => {
    const office = as(DEMO.office)
    const grades = await office.gradebook.studentGrades({
      studentId: DEMO.student612,
    })
    const item = grades[0]!.recent[0]!.lineItem
    await expect(
      office.gradebook.setResult({
        lineItemId: item.id,
        studentId: DEMO.student612,
        score: 1,
      })
    ).rejects.toThrow()
  })

  it("lets a teacher grade only their own classes", async () => {
    const teacher = as(DEMO.teacher)
    const [section] = await teacher.core.sections({})
    const book = await teacher.gradebook.section({ sectionId: section!.id })
    const saved = await teacher.gradebook.setResult({
      lineItemId: book.lineItems[0]!.id,
      studentId: book.students[0]!.id,
      score: 7,
    })
    expect(saved.score).toBe(7)
    const other = generateDataset().sections.find(
      (s) => !s.teacherIds.includes(DEMO.teacher)
    )!
    await expect(
      teacher.gradebook.section({ sectionId: other.id })
    ).rejects.toThrow()
  })
})

describe("fake school content", () => {
  it("shows a new student's grade as empty, not zero", async () => {
    const grades = await as(DEMO.principal).gradebook.studentGrades({
      studentId: "student-new",
    })
    expect(grades.some((g) => g.percent === null)).toBe(true)
  })

  it("lists unexplained absences first for the office", async () => {
    const list = await as(DEMO.office).attendance.absencesToday()
    expect(list.length).toBeGreaterThan(2)
    expect(list[0]!.record.reason).toBeUndefined()
    expect(list.at(-1)!.record.reason).toBeDefined()
  })

  it("gives the demo 7th grader missing work and the teacher work to grade", async () => {
    const todo = await as(DEMO.parent).assignments.todo({
      studentId: DEMO.student612,
    })
    expect(todo.some((t) => t.state === "overdue")).toBe(true)
    const toGrade = await as(DEMO.teacher).assignments.toGrade()
    expect(toGrade.length).toBeGreaterThan(0)
  })
})

describe("student import", () => {
  const csv = [
    "student_given_name,student_family_name,grade_level,guardian_given_name,guardian_family_name,guardian_email,guardian_phone",
    "Omar,Test,7,Rania,Test,rania@example.com,",
    "Huda,Test,3,Rania,Test,rania@example.com,",
    "Ali,Sample,K,Asma,Sample,,813-555-0199",
  ].join("\n")

  it("is for the office and principal only", async () => {
    await expect(as(DEMO.teacher).imports.preview({ csv })).rejects.toThrow()
    await expect(as(DEMO.billing).imports.preview({ csv })).rejects.toThrow()
  })

  it("adds one family per shared contact and one guardian record per person", async () => {
    const office = as(DEMO.office)
    const preview = await office.imports.preview({ csv })
    expect(preview.families.map((f) => f.rowLines)).toEqual([[2, 3], [4]])
    expect(preview.uncertain).toEqual([])
    const report = await office.imports.commit({ csv, decisions: {} })
    expect(report).toMatchObject({
      studentsAdded: 3,
      guardiansAdded: 2,
      familiesAdded: 2,
    })
  })
})

describe("emergency alerts", () => {
  it("only the principal can send them", async () => {
    const send = {
      template: "closure" as const,
      message: "School is closed today.",
      test: false,
    }
    await expect(as(DEMO.office).alerts.send(send)).rejects.toThrow()
    await expect(as(DEMO.teacher).alerts.audience()).rejects.toThrow()
  })

  it("reports delivery, lists families not reached, and posts an urgent announcement", async () => {
    let viewerId: string = DEMO.principal
    const principal = createFakeClient(() => viewerId, { latencyMs: 0 })
    const audience = await principal.alerts.audience()
    const test = await principal.alerts.send({
      template: "closure",
      message: "Test",
      test: true,
    })
    expect(test.report.sent).toBe(1)
    expect(await principal.alerts.latest()).toBeNull()

    const alert = await principal.alerts.send({
      template: "weather",
      message: "Closed for the storm.",
      test: false,
    })
    const r = alert.report
    expect(r.sent + r.optedOut).toBe(audience.phones)
    expect(r.delivered + r.failed).toBe(r.sent)
    expect(r.notReached.filter((f) => f.reason === "noMobile")).toHaveLength(
      audience.noMobile
    )
    expect((await principal.alerts.latest())?.id).toBe(alert.id)
    viewerId = DEMO.parent
    const news = await principal.announcements.list({})
    expect(news.find((a) => a.body === "Closed for the storm.")?.urgent).toBe(
      true
    )
  })
})

describe("calendar feeds", () => {
  it("gives a parent their children's due dates, named, with no grades", async () => {
    const feed = await as(DEMO.parent).calendar.feed({ scope: "me" })
    expect(feed.ics).toMatch(/^BEGIN:VCALENDAR\r\n/)
    expect(feed.ics).toContain("SUMMARY:Abdur-Rahman: ")
    expect(feed.ics).not.toMatch(/score|grade:|%/i)
  })

  it("keeps student names out of the public feed", async () => {
    const data = generateDataset()
    const feed = await as(DEMO.parent).calendar.feed({ scope: "public" })
    const students = data.people.filter((p) => p.role === "student")
    for (const s of students)
      expect(feed.ics).not.toContain(`${s.givenName} ${s.familyName}`)
  })

  it("lets only people in a class read its feed", async () => {
    const data = generateDataset()
    const notMine = data.sections.find(
      (s) => !s.teacherIds.includes(DEMO.teacher)
    )!
    await expect(
      as(DEMO.teacher).calendar.feed({
        scope: "section",
        sectionId: notMine.id,
      })
    ).rejects.toThrow()
  })
})

describe("OneRoster export", () => {
  it("is for the principal only", async () => {
    const opts = { email: true, parents: false }
    await expect(as(DEMO.office).exports.oneRoster(opts)).rejects.toThrow()
    expect(
      Object.keys(await as(DEMO.principal).exports.oneRoster(opts))
    ).toContain("users.csv")
  })
})

describe("combined admin permissions (#26)", () => {
  it("gives office plus billing the union: grades readable, still not changeable", async () => {
    const data = generateDataset()
    const billing = data.people.find((p) => p.id === DEMO.billing)!
    const asBilling = createRouterClient(router, {
      context: { db: data, viewerId: billing.id },
    })
    const student = data.people.find((p) => p.role === "student")!
    await expect(
      asBilling.gradebook.studentGrades({ studentId: student.id })
    ).rejects.toThrow()

    billing.permissions = ["billing", "office"]
    await expect(
      asBilling.gradebook.studentGrades({ studentId: student.id })
    ).resolves.toBeDefined()
    const section = data.sections.find((s) =>
      s.studentIds.includes(student.id)
    )!
    const item = data.lineItems.find((li) => li.sectionId === section.id)!
    await expect(
      asBilling.gradebook.setResult({
        lineItemId: item.id,
        studentId: student.id,
        score: 1,
      })
    ).rejects.toThrow()
  })
})

describe("projects board (#31)", () => {
  it("is never visible to parents or students", async () => {
    await expect(as(DEMO.parent).projects.list()).rejects.toThrow()
    await expect(as(DEMO.studentHigh).projects.list()).rejects.toThrow()
    expect(
      (await as(DEMO.billing).projects.list()).projects.length
    ).toBeGreaterThan(0)
  })

  it("lets owners and helpers move a project, and asks for what each stage needs", async () => {
    const teacher = as(DEMO.teacher)
    await expect(
      teacher.projects.move({ id: "project-science-fair", stage: "doing" })
    ).rejects.toThrow()
    const moved = await teacher.projects.move({
      id: "project-science-fair",
      stage: "doing",
      nextStep: "Book the gym",
    })
    expect(moved).toMatchObject({ stage: "doing", nextStep: "Book the gym" })
    // Not hers, and she isn't a helper: only a comment.
    await expect(
      teacher.projects.move({ id: "project-winter-concert", stage: "done" })
    ).rejects.toThrow()
    const commented = await teacher.projects.comment({
      id: "project-winter-concert",
      body: "Happy to help.",
    })
    expect(commented.comments.at(-1)?.authorId).toBe(DEMO.teacher)
  })

  it("puts open project due dates on the staff calendar only", async () => {
    const range = { from: "2026-12-01", to: "2027-03-01" }
    const staff = await as(DEMO.teacher).calendar.events(range)
    expect(
      staff.some((e) => e.kind === "project" && e.title === "Winter concert")
    ).toBe(true)
    expect(staff.some((e) => e.title === "Book fair fundraiser")).toBe(false)
    const family = await as(DEMO.parent).calendar.events(range)
    expect(family.some((e) => e.kind === "project")).toBe(false)
  })
})

describe("saved language (#25)", () => {
  it("keeps the viewer's language on their account", async () => {
    const client = as(DEMO.parent)
    expect((await client.core.me()).person.language).toBeUndefined()
    await client.core.setLanguage({ language: "ar" })
    expect((await client.core.me()).person.language).toBe("ar")
  })
})

describe("granting permissions (#26)", () => {
  it("is for the principal only, logs each change, and keeps one principal", async () => {
    let viewerId: string = DEMO.office
    const client = createFakeClient(() => viewerId, { latencyMs: 0 })
    await expect(
      client.core.setPermissions({
        personId: DEMO.office,
        permissions: ["office", "principal"],
      })
    ).rejects.toThrow()

    viewerId = DEMO.principal
    const office = await client.core.setPermissions({
      personId: DEMO.office,
      permissions: ["office", "billing"],
    })
    expect(office.permissions).toEqual(["billing", "office"])
    const [entry] = (await client.core.permissions()).log
    expect(entry).toMatchObject({
      actorId: DEMO.principal,
      subjectId: DEMO.office,
      before: ["office"],
      after: ["billing", "office"],
    })

    await expect(
      client.core.setPermissions({
        personId: DEMO.principal,
        permissions: ["office"],
      })
    ).rejects.toThrow()
    expect((await client.core.permissions()).log).toHaveLength(1)

    // Takes effect on the next request: office + billing now sees grades read-only.
    viewerId = DEMO.office
    const student = (await client.core.viewers()).find(
      (p) => p.role === "student"
    )!
    await expect(
      client.gradebook.studentGrades({ studentId: student.id })
    ).resolves.toBeDefined()
  })
})

describe("project log (#31)", () => {
  it("records stage changes and deletions; only the owner or principal deletes", async () => {
    let viewerId: string = DEMO.teacher
    const client = createFakeClient(() => viewerId, { latencyMs: 0 })
    await client.projects.move({
      id: "project-science-fair",
      stage: "doing",
      nextStep: "Book the gym",
    })
    await expect(
      client.projects.delete({ id: "project-winter-concert" })
    ).rejects.toThrow()
    await client.projects.delete({ id: "project-science-fair" })
    const { projects, log } = await client.projects.list()
    expect(projects.some((p) => p.id === "project-science-fair")).toBe(false)
    expect(log.map((e) => e.action)).toEqual([
      "project.deleted",
      "project.moved",
    ])
    expect(log[1]).toMatchObject({
      actorId: DEMO.teacher,
      from: "idea",
      to: "doing",
    })

    viewerId = DEMO.principal
    await client.projects.delete({ id: "project-winter-concert" })
    // Project changes stay out of the permissions log.
    expect((await client.core.permissions()).log).toHaveLength(0)
  })
})

describe("webhooks (#34)", () => {
  it("is for the principal; blocks private addresses; signs, tests, pauses and resends", async () => {
    let viewerId: string = DEMO.office
    const client = createFakeClient(() => viewerId, { latencyMs: 0 })
    const hook = {
      url: "https://hooks.example.org/school",
      events: ["alert.sent" as const],
    }
    await expect(client.webhooks.create(hook)).rejects.toThrow()

    viewerId = DEMO.principal
    await expect(
      client.webhooks.create({ ...hook, url: "http://192.168.1.5/hook" })
    ).rejects.toThrow()
    const { endpoint, secret } = await client.webhooks.create(hook)
    expect(secret).toMatch(/^whsec_/)
    expect(endpoint.secretEnd).toBe(secret.slice(-4))

    const test = await client.webhooks.test({ id: endpoint.id })
    expect(test).toMatchObject({
      test: true,
      status: "delivered",
      responseCode: 200,
    })
    expect(
      await verifyWebhook(
        secret,
        test.headers as never,
        test.body,
        Number(test.headers["webhook-timestamp"])
      )
    ).toBe(true)

    // A real alert reaches the subscribed endpoint; a paused one gets nothing.
    await client.alerts.send({
      template: "closure",
      message: "Closed today.",
      test: false,
    })
    await client.webhooks.setPaused({ id: endpoint.id, paused: true })
    await client.alerts.send({
      template: "allClear",
      message: "All clear.",
      test: false,
    })
    const { deliveries } = await client.webhooks.list()
    expect(deliveries.map((d) => d.event)).toEqual(["alert.sent", "alert.sent"])
    expect(JSON.parse(deliveries[0]!.body).data.template).toBe("closure")

    const again = await client.webhooks.resend({
      deliveryId: deliveries[0]!.id,
    })
    expect(again.id).not.toBe(deliveries[0]!.id)
    await client.webhooks.delete({ id: endpoint.id })
    expect((await client.webhooks.list()).endpoints).toHaveLength(0)
  })
})
