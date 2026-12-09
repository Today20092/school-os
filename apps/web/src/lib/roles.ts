import type { Person } from "@workspace/contract"

import { gradeName } from "@/lib/format"
import i18n from "@/lib/i18n"

/** "Parent", "Student · Grade 7", "Math teacher", "Principal". */
export function roleLabel(person: Person) {
  if (person.role === "student")
    return `${i18n.t("roles.student")} · ${gradeName(person.gradeLevel ?? 0)}`
  if (person.role === "admin")
    return i18n.t(`roles.${person.permissions[0] ?? "office"}`)
  if (person.role === "teacher") return person.title ?? i18n.t("roles.teacher")
  return i18n.t("roles.parent")
}

export const isK5 = (person: Person) =>
  person.role === "student" && (person.gradeLevel ?? 0) <= 5
