import type { Person } from "@workspace/contract"

// shortcut: import rules live with the fake server until the real server exists (#6); move them to the core import service then.

/** Columns of the students-and-families CSV template (#22). */
export const IMPORT_COLUMNS = [
  "student_given_name",
  "student_family_name",
  "grade_level",
  "guardian_given_name",
  "guardian_family_name",
  "guardian_email",
  "guardian_phone",
] as const

export type ImportRow = {
  line: number
  student: { givenName: string; familyName: string; gradeLevel: number }
  guardian: {
    givenName: string
    familyName: string
    email?: string
    phone?: string
  }
}

export type RowProblem = {
  line: number
  level: "error" | "warning"
  code: string
  detail?: string
}

export type ProposedFamily = {
  key: string
  rowLines: number[]
  /** Why these rows are one family: the shared contact. */
  matchedBy: string[]
}

export type Uncertain = {
  id: string
  kind:
    | "sameSurnameNoContact"
    | "sharedPhoneDifferentSurnames"
    | "possibleDuplicate"
  lines: number[]
  /** For family questions: the proposed families involved. */
  familyKeys: string[]
  detail: string
}

export type Decision = "join" | "separate" | "skip" | "add"

/** RFC 4180-style CSV: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ""
  let quoted = false
  const src = text.replace(/^﻿/, "")
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"'
        i++
      } else if (c === '"') quoted = false
      else field += c
    } else if (c === '"') quoted = true
    else if (c === ",") {
      row.push(field)
      field = ""
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++
      row.push(field)
      if (row.some((f) => f.trim() !== "")) rows.push(row)
      row = []
      field = ""
    } else field += c
  }
  row.push(field)
  if (row.some((f) => f.trim() !== "")) rows.push(row)
  return rows
}

export const normalizeEmail = (v?: string) =>
  v?.trim().toLowerCase() || undefined
/** US numbers to their last 10 digits, so "(813) 555-0101" and "813.555.0101" match. */
export const normalizePhone = (v?: string) => {
  const digits = v?.replace(/\D/g, "") ?? ""
  return digits.length >= 10 ? digits.slice(-10) : undefined
}

/** Reads the CSV into rows, reporting each problem with its line number in plain words. */
export function readRows(text: string): {
  rows: ImportRow[]
  problems: RowProblem[]
} {
  const [header, ...body] = parseCsv(text)
  const problems: RowProblem[] = []
  if (!header)
    return { rows: [], problems: [{ line: 1, level: "error", code: "empty" }] }
  const index = Object.fromEntries(
    header.map((h, i) => [h.trim().toLowerCase(), i])
  )
  const missing = IMPORT_COLUMNS.filter((c) => !(c in index))
  if (missing.length)
    return {
      rows: [],
      problems: [
        {
          line: 1,
          level: "error",
          code: "missingColumns",
          detail: missing.join(", "),
        },
      ],
    }

  const rows: ImportRow[] = []
  body.forEach((cells, i) => {
    const line = i + 2
    const get = (c: (typeof IMPORT_COLUMNS)[number]) =>
      (cells[index[c]!] ?? "").trim()
    const grade = get("grade_level").toUpperCase()
    const gradeLevel = grade === "K" ? 0 : Number(grade)
    if (!get("student_given_name") || !get("student_family_name")) {
      problems.push({ line, level: "error", code: "noStudentName" })
      return
    }
    if (!Number.isInteger(gradeLevel) || gradeLevel < 0 || gradeLevel > 12) {
      problems.push({
        line,
        level: "error",
        code: "badGrade",
        detail: get("grade_level") || undefined,
      })
      return
    }
    const email = normalizeEmail(get("guardian_email"))
    const phone = normalizePhone(get("guardian_phone"))
    if (
      get("guardian_email") &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email ?? "")
    ) {
      problems.push({
        line,
        level: "warning",
        code: "badEmail",
        detail: get("guardian_email"),
      })
    }
    if (get("guardian_phone") && !phone)
      problems.push({
        line,
        level: "warning",
        code: "badPhone",
        detail: get("guardian_phone"),
      })
    if (!email && !phone)
      problems.push({ line, level: "warning", code: "noContact" })
    rows.push({
      line,
      student: {
        givenName: get("student_given_name"),
        familyName: get("student_family_name"),
        gradeLevel,
      },
      guardian: {
        givenName: get("guardian_given_name"),
        familyName: get("guardian_family_name"),
        email,
        phone,
      },
    })
  })
  return { rows, problems }
}

/**
 * Groups rows into proposed families: rows that share a guardian email or phone
 * join one family (the owner's rule, #22). Then lists what a person must confirm,
 * because nothing merges silently.
 */
export function proposeFamilies(rows: ImportRow[], existing: Person[]) {
  // Union-find over rows, joined by shared contact.
  const parent = rows.map((_, i) => i)
  const find = (i: number): number =>
    parent[i] === i ? i : (parent[i] = find(parent[i]!))
  const byContact = new Map<string, number>()
  const via = new Map<number, Set<string>>()
  rows.forEach((row, i) => {
    for (const contact of [row.guardian.email, row.guardian.phone]) {
      if (!contact) continue
      const seen = byContact.get(contact)
      if (seen === undefined) byContact.set(contact, i)
      else {
        parent[find(i)] = find(seen)
        for (const k of [i, seen])
          via.set(k, (via.get(k) ?? new Set()).add(contact))
      }
    }
  })
  const groups = new Map<number, number[]>()
  rows.forEach((_, i) =>
    groups.set(find(i), [...(groups.get(find(i)) ?? []), i])
  )
  const families: ProposedFamily[] = [...groups.values()].map((members) => ({
    key: `fam-${rows[members[0]!]!.line}`,
    rowLines: members.map((m) => rows[m]!.line),
    matchedBy: [...new Set(members.flatMap((m) => [...(via.get(m) ?? [])]))],
  }))
  const familyOf = (line: number) =>
    families.find((f) => f.rowLines.includes(line))!
  const surnames = (f: ProposedFamily) =>
    new Set(
      f.rowLines.map((l) =>
        rows.find((r) => r.line === l)!.guardian.familyName.toLowerCase()
      )
    )

  const uncertain: Uncertain[] = []
  // Two families with the same surname and no shared contact may be one family with old details.
  for (let a = 0; a < families.length; a++) {
    for (let b = a + 1; b < families.length; b++) {
      const shared = [...surnames(families[a]!)].find(
        (s) => s && surnames(families[b]!).has(s)
      )
      if (shared) {
        uncertain.push({
          id: `surname-${families[a]!.key}-${families[b]!.key}`,
          kind: "sameSurnameNoContact",
          lines: [...families[a]!.rowLines, ...families[b]!.rowLines],
          familyKeys: [families[a]!.key, families[b]!.key],
          // Show the surname as the file wrote it, not lowercased.
          detail: rows.find(
            (r) => r.guardian.familyName.toLowerCase() === shared
          )!.guardian.familyName,
        })
      }
    }
  }
  // One phone shared by guardians with different surnames: a grandparent, a carpool, or a typo.
  for (const f of families) {
    const phones = new Map<string, Set<string>>()
    for (const l of f.rowLines) {
      const r = rows.find((x) => x.line === l)!
      if (r.guardian.phone)
        phones.set(
          r.guardian.phone,
          (phones.get(r.guardian.phone) ?? new Set()).add(
            r.guardian.familyName.toLowerCase()
          )
        )
    }
    for (const [phone, names] of phones) {
      if (names.size > 1)
        uncertain.push({
          id: `phone-${f.key}-${phone}`,
          kind: "sharedPhoneDifferentSurnames",
          lines: f.rowLines,
          familyKeys: [f.key],
          detail: phone,
        })
    }
  }
  // A student who may already be in school-os: same name and grade.
  for (const r of rows) {
    const match = existing.find(
      (p) =>
        p.role === "student" &&
        p.givenName.toLowerCase() === r.student.givenName.toLowerCase() &&
        p.familyName.toLowerCase() === r.student.familyName.toLowerCase() &&
        p.gradeLevel === r.student.gradeLevel
    )
    if (match)
      uncertain.push({
        id: `dup-${r.line}`,
        kind: "possibleDuplicate",
        lines: [r.line],
        familyKeys: [familyOf(r.line).key],
        detail: match.id,
      })
  }
  return { families, uncertain }
}

/**
 * Applies the office's decisions. Returns the final families (joined where asked)
 * and the rows to skip. Throws if any uncertain case has no decision.
 */
export function applyDecisions(
  families: ProposedFamily[],
  uncertain: Uncertain[],
  decisions: Record<string, Decision>
) {
  const undecided = uncertain.filter((u) => !decisions[u.id])
  if (undecided.length)
    throw new Error(`Undecided: ${undecided.map((u) => u.id).join(", ")}`)
  let result = families.map((f) => ({ ...f, rowLines: [...f.rowLines] }))
  const skipLines = new Set<number>()
  for (const u of uncertain) {
    const d = decisions[u.id]
    // A shared phone across surnames is either one family or a mistake to fix in the file and re-import.
    if (u.kind !== "sameSurnameNoContact" && d === "skip")
      u.lines.forEach((l) => skipLines.add(l))
    if (u.kind === "sameSurnameNoContact" && d === "join") {
      const [a, b] = u.familyKeys.map((k) =>
        result.find(
          (f) =>
            f.key === k ||
            f.rowLines.some((l) =>
              families.find((x) => x.key === k)?.rowLines.includes(l)
            )
        )!
      )
      if (a && b && a !== b) {
        a.rowLines.push(...b.rowLines)
        a.matchedBy.push(`confirmed: ${u.detail}`)
        result = result.filter((f) => f !== b)
      }
    }
  }
  return { families: result, skipLines }
}
