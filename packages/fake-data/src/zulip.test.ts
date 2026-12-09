import type { Person } from "@workspace/contract"
import { describe, expect, it } from "vitest"

import { attendanceSummary, planZulipSync } from "./zulip"

const person = (id: string, role: Person["role"], email?: string) =>
  ({
    id,
    schoolId: "s",
    givenName: id,
    familyName: "Test",
    role,
    email,
    permissions: [],
  }) as Person

describe("planZulipSync", () => {
  const people = [
    person("t1", "teacher", "t1@school.example"),
    person("t2", "teacher", "T2@school.example"),
    person("a1", "admin", "office@school.example"),
    person("noemail", "teacher"),
    person("dup1", "teacher", "shared@school.example"),
    person("dup2", "admin", "shared@school.example"),
    person("parent", "parent", "parent@example.com"),
    person("student", "student", "student@school.example"),
  ]
  const plan = planZulipSync({
    people,
    zulipUsers: [
      {
        user_id: 1,
        email: "t2@school.example",
        full_name: "T2",
        is_active: false,
      },
      {
        user_id: 2,
        email: "left@school.example",
        full_name: "Left",
        is_active: true,
      },
      {
        user_id: 3,
        email: "volunteer@gmail.com",
        full_name: "Not ours",
        is_active: true,
      },
      {
        user_id: 4,
        email: "office@school.example",
        full_name: "Office",
        is_active: true,
      },
    ],
    managedEmails: [
      "t2@school.example",
      "left@school.example",
      "office@school.example",
    ],
    mappings: [
      { channel: "teachers", memberIds: ["t1", "t2"] },
      { channel: "staff", memberIds: ["t1", "t2", "a1"] },
    ],
    channels: [
      {
        name: "staff",
        subscribers: [
          "office@school.example",
          "left@school.example",
          "volunteer@gmail.com",
        ],
      },
    ],
  })

  it("creates new staff, reactivates returning staff, and never sends parents or students", () => {
    expect(plan.create.map((c) => c.email)).toEqual(["t1@school.example"])
    expect(plan.reactivate).toEqual([
      { user_id: 1, email: "t2@school.example" },
    ])
    const all = JSON.stringify(plan)
    expect(all).not.toContain("parent@example.com")
    expect(all).not.toContain("student@school.example")
  })

  it("closes only accounts school-os manages", () => {
    expect(plan.deactivate).toEqual([
      { user_id: 2, email: "left@school.example" },
    ])
  })

  it("lists people it can't sync instead of guessing", () => {
    expect(plan.problems).toEqual([
      { personId: "noemail", reason: "noEmail" },
      { personId: "dup1", reason: "sharedEmail" },
      { personId: "dup2", reason: "sharedEmail" },
    ])
  })

  it("creates missing channels and keeps managed subscribers in step, leaving others alone", () => {
    expect(plan.createChannels).toEqual([
      {
        name: "teachers",
        subscribers: ["t1@school.example", "t2@school.example"],
      },
    ])
    expect(plan.subscribe).toEqual([
      { channel: "staff", emails: ["t1@school.example", "t2@school.example"] },
    ])
    expect(plan.unsubscribe).toEqual([
      { channel: "staff", emails: ["left@school.example"] },
    ])
  })
})

describe("attendanceSummary", () => {
  it("posts counts per grade with no names, and a short line when everyone is in", () => {
    const text = attendanceSummary(
      "2026-12-09",
      [
        { gradeLevel: 2, absent: 1, tardy: 0, unexplained: 1 },
        { gradeLevel: 0, absent: 0, tardy: 1, unexplained: 0 },
        { gradeLevel: 5, absent: 0, tardy: 0, unexplained: 0 },
      ],
      "https://school.example/"
    )
    expect(text.split("\n").slice(3, 5)).toEqual([
      "| K | 0 | 1 | 0 |",
      "| Grade 2 | 1 | 0 | 1 |",
    ])
    expect(text).not.toContain("Grade 5")
    expect(attendanceSummary("2026-12-10", [], "https://x/")).toContain(
      "everyone is in"
    )
  })
})
