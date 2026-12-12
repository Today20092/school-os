import { hasRole, type Person, starterKey } from "@school-os/contract";
import { gradeName } from "@school-os/ui/lib/format";
import i18n from "./i18n.ts";

/** "Parent", "Student · Grade 7", "Math teacher", "Principal", "4th grade teacher · Parent". */
export function roleLabel(person: Person) {
  if (!person.roles.length) return i18n.t("roles.none");
  if (hasRole(person, "student"))
    return `${i18n.t("roles.student")} · ${gradeName(person.gradeLevel ?? 0)}`;
  // Full access comes first in the list, then by name.
  const [first] = person.access;
  const starter = first && starterKey({ id: first.roleId, name: first.roleName });
  const staff = hasRole(person, "admin")
    ? starter
      ? i18n.t(`roles.${starter}`)
      : (first?.roleName ?? i18n.t("roles.office"))
    : hasRole(person, "teacher")
      ? (person.title ?? i18n.t("roles.teacher"))
      : undefined;
  if (!staff) return i18n.t("roles.parent");
  return hasRole(person, "parent") ? `${staff} · ${i18n.t("roles.parent")}` : staff;
}
