import { type AdminPermission, hasRole, type Person } from "./schemas.ts";

/**
 * Everything an admin can be allowed to do (issue 285). `classes`: can be limited to some grades or
 * classes. `school`: always school-wide. What teachers, parents and students may do comes from
 * their classes and children instead (access.ts).
 */
export const ABILITIES = {
  /** Class lists, registers and a student's classes. */
  viewStudents: "classes",
  /** Assignments, grades, units and discussions, with held scores. */
  viewWork: "classes",
  /** Set and grade work. */
  changeGrades: "classes",
  /** Absences, corrections and the register's export. */
  keepRegister: "classes",
  /** Post notices, and mark them urgent. */
  sendAnnouncements: "classes",
  /** Start conversations with families. */
  startConversations: "classes",
  /** Change or remove notices other people posted. */
  changeAnnouncements: "school",
  /** Open other people's threads, with a recorded reason. */
  overseeMessages: "school",
  grantCover: "school",
  /** Add and import students, families, staff, classes and class lists. */
  managePeople: "school",
  /** Import grades, and any class from Google Classroom. */
  importGrades: "school",
  /** Change or delete projects other people own. */
  manageProjects: "school",
  manageCalendarFeeds: "school",
  manageWebhooks: "school",
  manageRoles: "school",
  exportRecords: "school",
  readAudit: "school",
  readFeedback: "school",
  sendAlerts: "school",
} as const satisfies Record<string, "classes" | "school">;

export type Ability = keyof typeof ABILITIES;

const OFFICE = [
  "viewStudents",
  "viewWork",
  "keepRegister",
  "sendAnnouncements",
  "startConversations",
  "overseeMessages",
  "grantCover",
  "managePeople",
] as const satisfies Ability[];

/** What each admin permission set allows (#26, docs/privacy.md). Billing's come with the billing module. */
export const SET_ABILITIES: Record<AdminPermission, ReadonlySet<string>> = {
  principal: new Set(Object.keys(ABILITIES)),
  office: new Set(OFFICE),
  billing: new Set(),
};

/** May this person do this? Sets add up, and count only together with the admin role (issue 150). */
export const holds = (person: Pick<Person, "roles" | "permissions">, ability: Ability) =>
  hasRole(person, "admin") && person.permissions.some((set) => SET_ABILITIES[set].has(ability));
