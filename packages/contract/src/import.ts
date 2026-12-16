import { hasRole, PersonId, type Family, type Person } from "./schemas.ts";

// The CSV import rules (issue 22), used by the server.

/** A value the algorithm guarantees is there (an index in range, a row it just grouped). */
function got<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Import rules: a value that must exist is missing.");
  return value;
}

/** Columns of the students-and-families CSV template (issue 22). */
export const IMPORT_COLUMNS = [
  "student_given_name",
  "student_family_name",
  "grade_level",
  "guardian_given_name",
  "guardian_family_name",
  "guardian_email",
  "guardian_phone",
] as const;

/** Optional columns: the school's own student number, so a re-run updates instead of adding again. */
export const IMPORT_OPTIONAL_COLUMNS = ["student_id"] as const;

/** Why a file or a row can't import. Each has its text in the app's `import.problem`. */
export const IMPORT_PROBLEMS = [
  "empty",
  "missingColumns",
  "noStudentName",
  "badGrade",
  "badEmail",
  "badPhone",
  "noContact",
  "decidedSkip",
  "required",
  "badDays",
  "badTime",
  "unknownTeacher",
  "noTeacherRole",
  "unknownSection",
  "unknownStudent",
  "noCategory",
  "badPoints",
  "badDate",
  "outsideYear",
  "readOnly",
  "badScore",
  "emailTaken",
  "ungraded",
  "categorySkipped",
] as const;
export type ImportProblem = (typeof IMPORT_PROBLEMS)[number];

/** Why a run leaves a record as it is. Each has its text in the app's `import.reason`. */
export const IMPORT_REASONS = [
  "unchanged",
  "editedHere",
  "alreadyHere",
  "alreadyEnrolled",
  "notInSchool",
  "askOffice",
] as const;
export type ImportReason = (typeof IMPORT_REASONS)[number];

/** Where an imported record came from (#22): a re-run finds the record by its source and source ID. */
export type ImportRef = {
  kind: "person" | "section" | "lineItem";
  source: string;
  sourceId: string;
  recordId: string;
};

/** What a run will do, or did, to one record: the preview's lists and counts. */
export type ImportChange = {
  line: number;
  record: "student" | "guardian" | "family";
  action: "create" | "update" | "skip";
  name: string;
  reason?: ImportReason | undefined;
  flag?: ImportFlag | undefined;
};

/** Why the preview points a change out (#22): the person was edited in school-os since their last import, or the grade is in a closed grading period. */
export type ImportFlag = "editedSinceImport" | "readOnly";

/** A file row that can't import, with its problem code or "decidedSkip". */
export type SkippedRow = { line: number; code: ImportProblem; detail?: string | undefined };

export type ImportRow = {
  line: number;
  student: {
    givenName: string;
    familyName: string;
    gradeLevel: number;
    sourceId?: string | undefined;
  };
  guardian: {
    givenName: string;
    familyName: string;
    email?: string | undefined;
    phone?: string | undefined;
  };
};

export type RowProblem = {
  line: number;
  level: "error" | "warning";
  code: ImportProblem;
  detail?: string | undefined;
};

export type ProposedFamily = {
  key: string;
  rowLines: number[];
  /** Why these rows are one family: the shared contact. */
  matchedBy: string[];
};

export type Uncertain = {
  id: string;
  kind:
    | "sameSurnameNoContact"
    | "sharedPhoneDifferentSurnames"
    | "possibleDuplicate"
    | "guardianOtherChildren";
  lines: number[];
  /** For family questions: the proposed families involved. */
  familyKeys: string[];
  detail: string;
};

/** The office's answers to an uncertain case; "same" links a possible duplicate to the student already here. */
export const DECISIONS = ["join", "separate", "skip", "add", "same"] as const;
export type Decision = (typeof DECISIONS)[number];

/** RFC 4180-style CSV: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = got(src[i]);
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((f) => f.trim() !== "")) rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== "")) rows.push(row);
  return rows;
}

export const normalizeEmail = (v?: string) => v?.trim().toLowerCase() || undefined;
/** US numbers to their last 10 digits, so "(813) 555-0101" and "813.555.0101" match. */
export const normalizePhone = (v?: string) => {
  const digits = v?.replace(/\D/g, "") ?? "";
  return digits.length >= 10 ? digits.slice(-10) : undefined;
};

/** Which file column holds each template field, for files that don't use the template's names. */
export type ColumnMapping = Partial<Record<string, string>>;

/** Reads the CSV into rows, reporting each problem with its line number in plain words. */
export function readRows(
  text: string,
  mapping: ColumnMapping = {},
): {
  rows: ImportRow[];
  problems: RowProblem[];
} {
  const [header, ...body] = parseCsv(text);
  const problems: RowProblem[] = [];
  if (!header) return { rows: [], problems: [{ line: 1, level: "error", code: "empty" }] };
  const headers = Object.fromEntries(header.map((h, i) => [h.trim().toLowerCase(), i]));
  const at = (field: string): number | undefined =>
    headers[(mapping[field] ?? field).trim().toLowerCase()];
  const missing = IMPORT_COLUMNS.filter((c) => at(c) === undefined);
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
    };

  const rows: ImportRow[] = [];
  body.forEach((cells, i) => {
    const line = i + 2;
    const get = (c: (typeof IMPORT_COLUMNS)[number] | (typeof IMPORT_OPTIONAL_COLUMNS)[number]) => {
      const col = at(c);
      return col === undefined ? "" : (cells[col] ?? "").trim();
    };
    const grade = get("grade_level").toUpperCase();
    const gradeLevel = grade === "K" ? 0 : Number(grade);
    if (!get("student_given_name") || !get("student_family_name")) {
      problems.push({ line, level: "error", code: "noStudentName" });
      return;
    }
    if (!Number.isInteger(gradeLevel) || gradeLevel < 0 || gradeLevel > 12) {
      problems.push({
        line,
        level: "error",
        code: "badGrade",
        detail: get("grade_level") || undefined,
      });
      return;
    }
    const email = normalizeEmail(get("guardian_email"));
    const phone = normalizePhone(get("guardian_phone"));
    if (get("guardian_email") && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email ?? "")) {
      problems.push({
        line,
        level: "warning",
        code: "badEmail",
        detail: get("guardian_email"),
      });
    }
    if (get("guardian_phone") && !phone)
      problems.push({
        line,
        level: "warning",
        code: "badPhone",
        detail: get("guardian_phone"),
      });
    if (!email && !phone) problems.push({ line, level: "warning", code: "noContact" });
    rows.push({
      line,
      student: {
        givenName: get("student_given_name"),
        familyName: get("student_family_name"),
        gradeLevel,
        ...(get("student_id") ? { sourceId: get("student_id") } : {}),
      },
      guardian: {
        givenName: get("guardian_given_name"),
        familyName: get("guardian_family_name"),
        email,
        phone,
      },
    });
  });
  return { rows, problems };
}

/**
 * Groups rows into proposed families: rows that share a guardian email or phone
 * join one family (the owner's rule, #22). Then lists what a person must confirm,
 * because nothing merges silently.
 */
export function proposeFamilies(
  rows: ImportRow[],
  existing: Person[],
  refs: ImportRef[] = [],
  knownFamilies: FamilyLinks[] = [],
) {
  // Union-find over rows, joined by shared contact.
  const parent = rows.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(got(parent[i]))));
  const byContact = new Map<string, number>();
  const via = new Map<number, Set<string>>();
  rows.forEach((row, i) => {
    for (const contact of [row.guardian.email, row.guardian.phone]) {
      if (!contact) continue;
      const seen = byContact.get(contact);
      if (seen === undefined) byContact.set(contact, i);
      else {
        parent[find(i)] = find(seen);
        for (const k of [i, seen]) via.set(k, (via.get(k) ?? new Set()).add(contact));
      }
    }
  });
  const groups = new Map<number, number[]>();
  rows.forEach((_, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), i]));
  const families: ProposedFamily[] = [...groups.values()].map((members) => ({
    key: `fam-${got(rows[got(members[0])]).line}`,
    rowLines: members.map((m) => got(rows[m]).line),
    matchedBy: [...new Set(members.flatMap((m) => [...(via.get(m) ?? [])]))],
  }));
  const familyOf = (line: number) => got(families.find((f) => f.rowLines.includes(line)));
  const surnames = (f: ProposedFamily) =>
    new Set(
      f.rowLines.map((l) => got(rows.find((r) => r.line === l)).guardian.familyName.toLowerCase()),
    );

  // A family whose students were all imported before was settled then; a re-run doesn't ask again.
  const settled = (f: ProposedFamily) =>
    f.rowLines.every((l) => {
      const r = rows.find((x) => x.line === l);
      return r && knownStudent(refs, r.student, existing);
    });
  const uncertain: Uncertain[] = [];
  // Two families with the same surname and no shared contact may be one family with old details.
  for (let a = 0; a < families.length; a++) {
    for (let b = a + 1; b < families.length; b++) {
      const fa = got(families[a]);
      const fb = got(families[b]);
      const shared = [...surnames(fa)].find((s) => s && surnames(fb).has(s));
      if (shared && !(settled(fa) && settled(fb))) {
        uncertain.push({
          id: `surname-${fa.key}-${fb.key}`,
          kind: "sameSurnameNoContact",
          lines: [...fa.rowLines, ...fb.rowLines],
          familyKeys: [fa.key, fb.key],
          // Show the surname as the file wrote it, not lowercased.
          detail: got(rows.find((r) => r.guardian.familyName.toLowerCase() === shared)).guardian
            .familyName,
        });
      }
    }
  }
  // One phone shared by guardians with different surnames: a grandparent, a carpool, or a typo.
  for (const f of families.filter((x) => !settled(x))) {
    const phones = new Map<string, Set<string>>();
    for (const l of f.rowLines) {
      const r = got(rows.find((x) => x.line === l));
      if (r.guardian.phone)
        phones.set(
          r.guardian.phone,
          (phones.get(r.guardian.phone) ?? new Set()).add(r.guardian.familyName.toLowerCase()),
        );
    }
    for (const [phone, names] of phones) {
      if (names.size > 1)
        uncertain.push({
          id: `phone-${f.key}-${phone}`,
          kind: "sharedPhoneDifferentSurnames",
          lines: f.rowLines,
          familyKeys: [f.key],
          detail: phone,
        });
    }
  }
  // A student who may already be in school-os: same name and grade. One found by source ID is no question.
  for (const r of rows) {
    if (knownStudent(refs, r.student, existing)) continue;
    const match = existing.find((p) => sameStudent(p, r.student));
    if (match)
      uncertain.push({
        id: `dup-${r.line}`,
        kind: "possibleDuplicate",
        lines: [r.line],
        familyKeys: [familyOf(r.line).key],
        detail: match.id,
      });
  }
  // A guardian here listed only with children they don't already have: perhaps another person with
  // the same contact, or a second household. Asked once per guardian; a new sibling beside a known child isn't.
  const byGuardian = new Map<PersonId, ImportRow[]>();
  for (const r of rows) {
    const id = existingGuardian(existing, r.guardian);
    if (id) byGuardian.set(id, [...(byGuardian.get(id) ?? []), r]);
  }
  for (const [id, mine] of byGuardian) {
    const theirs = new Set(
      knownFamilies.filter((f) => f.guardianIds.includes(id)).flatMap((f) => f.studentIds),
    );
    if (!theirs.size) continue;
    // Their own child: found as the rest of the import finds students, or by name and grade among theirs.
    const theirChild = (r: ImportRow) => {
      const childId = knownStudent(refs, r.student, existing)?.id;
      return childId
        ? theirs.has(childId)
        : existing.some((p) => theirs.has(p.id) && sameStudent(p, r.student));
    };
    if (mine.some(theirChild)) continue;
    const first = got(mine[0]);
    uncertain.push({
      id: `guardian-${id}`,
      kind: "guardianOtherChildren",
      lines: mine.map((r) => r.line),
      familyKeys: [...new Set(mine.map((r) => familyOf(r.line).key))],
      detail: `${first.guardian.givenName} ${first.guardian.familyName}`.trim(),
    });
  }
  return { families, uncertain };
}

const lower = (v: string) => v.trim().toLowerCase();
/**
 * Someone already here a file's guardian is: their email with the same given name (couples share family
 * addresses), or their phone with the same full name (families share phones).
 */
const existingGuardian = (existing: Person[], g: ImportRow["guardian"]) =>
  existing.find(
    (p) =>
      (g.email &&
        normalizeEmail(p.email) === g.email &&
        lower(p.givenName) === lower(g.givenName)) ||
      (g.phone &&
        normalizePhone(p.phone) === g.phone &&
        lower(p.givenName) === lower(g.givenName) &&
        lower(p.familyName) === lower(g.familyName)),
  )?.id;

/**
 * Applies the office's decisions. Returns the final families (joined where asked)
 * and the rows to skip. Throws if any uncertain case has no decision.
 */
export function applyDecisions(
  families: ProposedFamily[],
  uncertain: Uncertain[],
  decisions: Record<string, Decision>,
) {
  const undecided = uncertain.filter((u) => !decisions[u.id]);
  if (undecided.length) throw new Error(`Undecided: ${undecided.map((u) => u.id).join(", ")}`);
  let result = families.map((f) => ({ ...f, rowLines: [...f.rowLines] }));
  const skipLines = new Set<number>();
  /** Rows the office said are a student already here, by line: that student's ID. */
  const sameAs = new Map<number, PersonId>();
  for (const u of uncertain) {
    const d = decisions[u.id];
    if (u.kind === "possibleDuplicate" && d === "same")
      u.lines.forEach((l) => sameAs.set(l, PersonId.parse(u.detail)));
    // A shared phone across surnames is either one family or a mistake to fix in the file and re-import;
    // a possible duplicate or a guardian with other children is added, linked, or left out.
    if (u.kind !== "sameSurnameNoContact" && d === "skip") u.lines.forEach((l) => skipLines.add(l));
    if (u.kind === "sameSurnameNoContact" && d === "join") {
      const [a, b] = u.familyKeys.map((k) =>
        got(
          result.find(
            (f) =>
              f.key === k ||
              f.rowLines.some((l) => families.find((x) => x.key === k)?.rowLines.includes(l)),
          ),
        ),
      );
      if (a && b && a !== b) {
        a.rowLines.push(...b.rowLines);
        a.matchedBy.push(`confirmed: ${u.detail}`);
        result = result.filter((f) => f !== b);
      }
    }
  }
  return { families: result, skipLines, sameAs };
}

/** A student here with a file row's name and grade. */
const sameStudent = (p: Person, s: ImportRow["student"]) =>
  hasRole(p, "student") &&
  lower(p.givenName) === lower(s.givenName) &&
  lower(p.familyName) === lower(s.familyName) &&
  p.gradeLevel === s.gradeLevel;

/**
 * Students' import refs for rows with no student ID: keyed by the row's name and grade, so a re-run finds
 * the student a past run added or the office called the same student.
 * shortcut: the key holds the grade, so next year's file asks once more; add the template's own key if it gets one.
 */
const ROW_SOURCE = "csv-row";
const rowKey = (s: ImportRow["student"]) =>
  `${lower(s.givenName)} ${lower(s.familyName)}/${s.gradeLevel}`;

/** The student a row was imported as, if they're still here: by its source ID, or else by its row key. */
const knownStudent = (refs: ImportRef[], s: ImportRow["student"], people: Person[]) => {
  const [source, sourceId] = s.sourceId ? ["csv", s.sourceId] : [ROW_SOURCE, rowKey(s)];
  const id = refs.find(
    (r) => r.kind === "person" && r.source === source && r.sourceId === sourceId,
  )?.recordId;
  const found = people.find((p) => p.id === id);
  // Two students here with the row's name and grade: the key can't tell them apart, so ask.
  if (!s.sourceId && people.filter((p) => sameStudent(p, s)).length > 1) return undefined;
  return found;
};

/** Guardians' import refs: the source that keys a guardian by a child, so one with no email or phone is found again. */
const GUARDIAN_SOURCE = "csv-guardian";
const guardianKey = (studentId: string, g: { givenName: string; familyName: string }) =>
  `${studentId}/${g.givenName.trim().toLowerCase()} ${g.familyName.trim().toLowerCase()}`;

/**
 * The refs a commit stores for one planned family, once its people have IDs (in plan order): each
 * student's source ID or row key, and each guardian keyed by every child of the family, so a re-run finds them all.
 */
export function importRefsFor(
  fam: ImportPlan["families"][number],
  studentIds: readonly PersonId[],
  guardianIds: readonly PersonId[],
): ImportRef[] {
  const students = fam.students.flatMap((s, i) => {
    const id = studentIds[i];
    return id ? [{ ...s, id }] : [];
  });
  return [
    ...students.map((s) => ({
      kind: "person" as const,
      ...(s.sourceId
        ? { source: "csv", sourceId: s.sourceId }
        : { source: ROW_SOURCE, sourceId: rowKey(s) }),
      recordId: s.id,
    })),
    ...fam.guardians.flatMap((g, i) => {
      const recordId = guardianIds[i];
      return recordId
        ? students.map((s) => ({
            kind: "person" as const,
            source: GUARDIAN_SOURCE,
            sourceId: guardianKey(s.id, g),
            recordId,
          }))
        : [];
    }),
  ];
}

export type FamilyLinks = Pick<Family, "id" | "studentIds" | "guardianIds">;

export type ImportPlan = {
  families: {
    name: string;
    /** A re-run adds to the family the known students are already in. */
    existingFamilyId?: string | undefined;
    /** `existingId`: found by source ID, so updated instead of added. */
    students: (ImportRow["student"] & { line: number; existingId?: PersonId | undefined })[];
    /** One per person: rows repeating a guardian's name with the same email or phone are one guardian. */
    guardians: (ImportRow["guardian"] & {
      line: number;
      /** Someone already in school-os (a parent of an older child, a teacher who is a parent): reuse them. */
      existingId?: PersonId | undefined;
    })[];
  }[];
  rowsSkipped: SkippedRow[];
  changes: ImportChange[];
};

/** What a commit adds, from the rows and the decided families. Storage-free, so every server adds the same. */
export function planImport(
  rows: ImportRow[],
  families: ProposedFamily[],
  skipLines: Set<number>,
  existing: Person[] = [],
  known: {
    refs?: ImportRef[];
    families?: FamilyLinks[];
    /** People edited in school-os since their last import: their updates are flagged. */
    edited?: readonly string[];
  } = {},
  sameAs: ReadonlyMap<number, PersonId> = new Map(),
): ImportPlan {
  const changes: ImportChange[] = [];
  const fullName = (p: { givenName: string; familyName: string }) =>
    `${p.givenName} ${p.familyName}`.trim();
  // One person per email address (sign-in finds people by it): a new guardian whose address someone
  // already has is added without it, keeping their phone.
  const taken = new Set(existing.flatMap((p) => normalizeEmail(p.email) ?? []));
  const planned: ImportPlan["families"] = [];
  for (const fam of families) {
    const famRows = rows.filter((r) => fam.rowLines.includes(r.line) && !skipLines.has(r.line));
    if (!famRows.length) continue;
    // A child listed once per guardian is one child: the same source ID, or else the same name and grade.
    const students = famRows
      .map((r) => {
        const found = knownStudent(known.refs ?? [], r.student, existing)?.id ?? sameAs.get(r.line);
        return { ...r.student, line: r.line, existingId: found };
      })
      .filter(
        (st, i, all) =>
          all.findIndex((o) =>
            o.sourceId && st.sourceId
              ? o.sourceId === st.sourceId
              : lower(o.givenName) === lower(st.givenName) &&
                lower(o.familyName) === lower(st.familyName) &&
                o.gradeLevel === st.gradeLevel,
          ) === i,
      );
    // A guardian imported before for one of these children, found by the key the commit stored.
    const byChild = (g: ImportRow["guardian"]) => {
      const keys = new Set(
        students.flatMap((s) => (s.existingId ? [guardianKey(s.existingId, g)] : [])),
      );
      const id = known.refs?.find(
        (r) => r.kind === "person" && r.source === GUARDIAN_SOURCE && keys.has(r.sourceId),
      )?.recordId;
      return existing.find((p) => p.id === id)?.id;
    };
    const guardians = famRows
      .filter((r) => {
        const g = r.guardian;
        const same = famRows.find(
          (o) =>
            o.line < r.line &&
            ((g.email && o.guardian.email === g.email) ||
              (g.phone && o.guardian.phone === g.phone)) &&
            o.guardian.givenName === g.givenName,
        );
        return g.givenName && !same;
      })
      .map((r) => ({
        ...r.guardian,
        line: r.line,
        existingId: existingGuardian(existing, r.guardian) ?? byChild(r.guardian),
      }))
      .filter(
        (g, i, all) => !g.existingId || all.findIndex((o) => o.existingId === g.existingId) === i,
      )
      .map((g) => {
        if (g.existingId || !g.email) return g;
        if (taken.has(g.email)) return { ...g, email: undefined };
        taken.add(g.email);
        return g;
      });
    const existingFamilyId = known.families?.find((f) =>
      students.some((s) => s.existingId && f.studentIds.includes(s.existingId)),
    )?.id;
    const name = `${got(famRows[0]).guardian.familyName || got(famRows[0]).student.familyName} family`;
    if (!existingFamilyId)
      changes.push({ line: got(famRows[0]).line, record: "family", action: "create", name });
    for (const s of students) {
      const before = existing.find((p) => p.id === s.existingId);
      const same =
        before &&
        before.givenName === s.givenName &&
        before.familyName === s.familyName &&
        before.gradeLevel === s.gradeLevel;
      changes.push({
        line: s.line,
        record: "student",
        action: !before ? "create" : same ? "skip" : "update",
        name: fullName(s),
        ...(same ? { reason: "unchanged" } : {}),
        ...(before && !same && known.edited?.includes(before.id)
          ? { flag: "editedSinceImport" as const }
          : {}),
      });
    }
    for (const g of guardians)
      changes.push({
        line: g.line,
        record: "guardian",
        action: g.existingId ? "skip" : "create",
        name: fullName(g),
        ...(g.existingId ? { reason: "alreadyHere" } : {}),
      });
    planned.push({ name, existingFamilyId, students, guardians });
  }
  const rowsSkipped = [...skipLines]
    .sort((a, b) => a - b)
    .map((line) => ({ line, code: "decidedSkip" as const }));
  return { families: planned, rowsSkipped, changes };
}

/** The whole commit decision: read the file, propose families, apply the office's decisions. */
export function importPlanFor(
  csv: string,
  existing: Person[],
  decisions: Record<string, Decision>,
  known: {
    refs?: ImportRef[];
    families?: FamilyLinks[];
    /** People edited in school-os since their last import: their updates are flagged. */
    edited?: readonly string[];
  } = {},
  mapping: ColumnMapping = {},
): ImportPlan & { undecided: number } {
  const { rows, problems } = readRows(csv, mapping);
  const proposal = proposeFamilies(rows, existing, known.refs, known.families);
  const undecided = proposal.uncertain.filter((u) => !decisions[u.id]).length;
  // applyDecisions needs every decision; with any missing, there is nothing to add yet.
  if (undecided) return { families: [], rowsSkipped: [], changes: [], undecided };
  const { families, skipLines, sameAs } = applyDecisions(
    proposal.families,
    proposal.uncertain,
    decisions,
  );
  const plan = planImport(rows, families, skipLines, existing, known, sameAs);
  const unreadable = problems
    .filter((p) => p.level === "error")
    .map(({ line, code, detail }) => ({ line, code, ...(detail ? { detail } : {}) }));
  const rowsSkipped = [...unreadable, ...plan.rowsSkipped].sort((a, b) => a.line - b.line);
  return { ...plan, rowsSkipped, undecided };
}
