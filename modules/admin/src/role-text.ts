import {
  starterKey,
  type Ability,
  type RoleScope,
  type Section,
  type StaffRole,
} from "@school-os/contract";
import { useTranslation } from "react-i18next";

import { useFormat } from "./format.ts";

/** A class as the role screens name it. */
export type RoleSection = Pick<Section, "id" | "courseName" | "gradeLevel" | "room">;

/** Abilities in the order and groups people think of them. The typed check below keeps it complete. */
export const ABILITY_AREAS = {
  students: ["viewStudents", "managePeople", "grantCover"],
  attendance: ["takeAttendance", "keepRegister"],
  work: ["viewWork", "changeGrades", "importGrades"],
  messages: [
    "startConversations",
    "overseeMessages",
    "readNotices",
    "sendAnnouncements",
    "changeAnnouncements",
    "sendAlerts",
  ],
  school: [
    "manageRoles",
    "readAudit",
    "exportRecords",
    "readFeedback",
    "manageProjects",
    "manageCalendarFeeds",
    "manageWebhooks",
  ],
} as const satisfies Record<string, readonly Ability[]>;

type Area = keyof typeof ABILITY_AREAS;
/** Fails to compile when an ability has no area, so the editor can't leave one out. */
type Missing = Exclude<Ability, (typeof ABILITY_AREAS)[Area][number]>;
export const AREAS: [Missing] extends [never] ? readonly Area[] : never = [
  "students",
  "attendance",
  "work",
  "messages",
  "school",
];

/** Roles, limits and abilities in the viewer's language. */
export function useRoleText() {
  const { t, i18n } = useTranslation();
  const { gradeName } = useFormat();
  const list = (items: string[]) =>
    new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(items);
  return {
    list,
    /** A starting role keeps its translated name until the school renames it. */
    roleName: (role: Pick<StaffRole, "id" | "name">) => {
      const starter = starterKey(role);
      return starter ? t(`roles.${starter}`) : role.name;
    },
    /** Several abilities on one line; each is a phrase of its own, so a sentence list would not read. */
    abilities: (abilities: readonly Ability[]) =>
      abilities.map((a) => t(`permissions.ability.${a}`)).join(" · "),
    ability: (ability: Ability) => t(`permissions.ability.${ability}`),
    scope: (scope: RoleScope, sections: RoleSection[]) => {
      switch (scope.kind) {
        case "school":
          return t("permissions.scopeSchool");
        case "grades":
          return list(scope.gradeLevels.toSorted((a, b) => a - b).map(gradeName));
        case "classes":
          return list(
            scope.sectionIds.map(
              (id) =>
                sections.find((s) => s.id === id)?.courseName ?? t("permissions.unknownClass"),
            ),
          );
        default:
          return scope satisfies never;
      }
    },
  };
}
