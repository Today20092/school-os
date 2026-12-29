import type { ContractRouterClient } from "@orpc/contract";
import { coreProcedures } from "./modules/core.ts";
import { gradebookProcedures } from "./modules/gradebook.ts";
import { assignmentsProcedures } from "./modules/assignments.ts";
import { attendanceProcedures } from "./modules/attendance.ts";
import { announcementsProcedures } from "./modules/announcements.ts";
import { discussionsProcedures } from "./modules/discussions.ts";
import { quizzesProcedures } from "./modules/quizzes.ts";
import { rubricsProcedures } from "./modules/rubrics.ts";
import { unitsProcedures } from "./modules/units.ts";
import { projectsProcedures } from "./modules/projects.ts";
import { groupsProcedures } from "./modules/groups.ts";
import { calendarProcedures } from "./modules/calendar.ts";
import { messagingProcedures } from "./modules/messaging.ts";
import { staffHubProcedures } from "./modules/staffHub.ts";
import { webhooksProcedures } from "./modules/webhooks.ts";
import { alertsProcedures } from "./modules/alerts.ts";
import { drillsProcedures } from "./modules/drills.ts";
import { conferencesProcedures } from "./modules/conferences.ts";
import { exportsProcedures } from "./modules/exports.ts";
import { importsProcedures } from "./modules/imports.ts";
import { feedbackProcedures } from "./modules/feedback.ts";
import { incidentsProcedures } from "./modules/incidents.ts";
import { homeProcedures } from "./modules/home.ts";
import { linksProcedures } from "./modules/links.ts";
import { surveysProcedures } from "./modules/surveys.ts";
import { lunchProcedures } from "./modules/lunch.ts";
import { memoProcedures } from "./modules/memo.ts";
import { standardsProcedures } from "./modules/standards.ts";
import { studentsProcedures } from "./modules/students.ts";

// One slice per module in modules/<name>.ts. Add a module with one import and one line here (ADR 0009).
export const contract = {
  core: coreProcedures,
  gradebook: gradebookProcedures,
  assignments: assignmentsProcedures,
  attendance: attendanceProcedures,
  announcements: announcementsProcedures,
  discussions: discussionsProcedures,
  quizzes: quizzesProcedures,
  rubrics: rubricsProcedures,
  units: unitsProcedures,
  projects: projectsProcedures,
  groups: groupsProcedures,
  calendar: calendarProcedures,
  messaging: messagingProcedures,
  staffHub: staffHubProcedures,
  webhooks: webhooksProcedures,
  alerts: alertsProcedures,
  drills: drillsProcedures,
  conferences: conferencesProcedures,
  exports: exportsProcedures,
  imports: importsProcedures,
  feedback: feedbackProcedures,
  incidents: incidentsProcedures,
  home: homeProcedures,
  links: linksProcedures,
  surveys: surveysProcedures,
  lunch: lunchProcedures,
  memo: memoProcedures,
  standards: standardsProcedures,
  students: studentsProcedures,
};

export type Contract = typeof contract;
export type ApiClient = ContractRouterClient<Contract>;
export { searchTokens, searchKey } from "./search.ts";

/** Every procedure's dotted path, such as "core.roster", so a typo or a rename in a list fails `tsc`. */
export type ProcedurePath<T = Contract, P extends string = ""> = {
  [K in keyof T & string]: T[K] extends { "~orpc": unknown }
    ? `${P}${K}`
    : ProcedurePath<T[K], `${P}${K}.`>;
}[keyof T & string];
export type { ModuleCommand, ModuleManifest, ModuleNavItem, ModuleWidget } from "./module.ts";
export {
  commandsFor,
  mayInSomeClass,
  worksInClasses,
  homeLayout,
  navFor,
  phonePlaces,
  widgetsFor,
} from "./module.ts";
export * from "./schemas.ts";
export * from "./school-settings.ts";
export { NoNul } from "./record.ts";
export { newRequestId } from "./request-id.ts";
export * from "./audit-entry.ts";
export { isPrivateEndpoint, SafePath } from "./endpoints.ts";
export * from "./import.ts";
export * from "./import-records.ts";
export * from "./classroom.ts";
export * from "./classroom-demo.ts";
export * from "./oneroster.ts";
export * from "./abilities.ts";
export * from "./staff-roles.ts";
export * from "./access.ts";
export * from "./permissions.ts";
export * from "./projects.ts";
export * from "./errors.ts";
export * from "./assignments.ts";
export * from "./units.ts";
export * from "./quizzes.ts";
export * from "./rubrics.ts";
export {
  classGlance,
  countedScore,
  counts,
  daysLate,
  gradeMove,
  gradeTrend,
  gradeWorkings,
  handInStatus,
  letterFor,
  noRules,
  onTodoList,
  periodClosed,
  periodOn,
  recentGrades,
  scoreAsCounted,
  type TodoState,
  todoState,
  trendWithFinal,
  TURNED_IN,
  workStatus,
  weightedPercent,
  isDecided,
  isTurnedIn,
} from "./grading.ts";
export { countWords, plainText, wordCount } from "./discussions.ts";
export { schoolLanguage } from "./languages.ts";
export * from "./announcements.ts";
export { SMS_COST_PER_SEGMENT, smsSegments } from "./sms.ts";
export { type FeedEvent, schoolInstant, toICalendar } from "./ical.ts";

export * from "./modules/core.ts";
export * from "./modules/gradebook.ts";
export * from "./modules/assignments.ts";
export * from "./modules/attendance.ts";
export * from "./modules/announcements.ts";
export * from "./modules/memo.ts";
export * from "./modules/discussions.ts";
export * from "./modules/quizzes.ts";
export * from "./modules/rubrics.ts";
export * from "./modules/units.ts";
export * from "./modules/projects.ts";
export * from "./modules/groups.ts";
export * from "./modules/calendar.ts";
export * from "./modules/messaging.ts";
export * from "./modules/staffHub.ts";
export * from "./modules/webhooks.ts";
export * from "./modules/alerts.ts";
export * from "./modules/drills.ts";
export * from "./modules/conferences.ts";
export * from "./modules/exports.ts";
export * from "./modules/imports.ts";
export * from "./modules/feedback.ts";
export * from "./modules/incidents.ts";
export * from "./modules/home.ts";
export * from "./modules/links.ts";
export * from "./modules/surveys.ts";
export * from "./modules/students.ts";
export * from "./modules/lunch.ts";
export * from "./modules/standards.ts";
