import type { Announcement, AnnouncementAudience } from "./modules/announcements.ts";
import { hasRole, type Person, type Section } from "./schemas.ts";
import { hasFullAccess, holds, holdsForGrade } from "./abilities.ts";

type Poster = Pick<Person, "id" | "roles" | "access">;

/**
 * Who may post to an audience (issue 566): families of a class its teacher, families of a grade or
 * the school `sendAnnouncements`, all staff and a group's staff `postAllStaff`, and a staff group
 * also `postStaffChannel` while the poster is in it (`staffGroupIds`, the groups they are in today).
 * Screens and the server share it.
 */
export function canAnnounce(
  person: Poster,
  audience: AnnouncementAudience,
  section?: Pick<Section, "id" | "teacherIds">,
  staffGroupIds: readonly string[] = [],
) {
  switch (audience.scope) {
    case "school":
      return holds(person, "sendAnnouncements");
    case "grade":
      return holdsForGrade(person, "sendAnnouncements", audience.gradeLevel);
    case "section":
      return (
        section?.id === audience.sectionId &&
        ((hasRole(person, "teacher") && section.teacherIds.includes(person.id)) ||
          holds(person, "sendAnnouncements", section.id))
      );
    case "group":
      return holds(person, audience.to === "staff" ? "postAllStaff" : "sendAnnouncements");
    case "staff":
      return holds(person, "postAllStaff");
    case "staffGroup":
      return (
        holds(person, "postAllStaff") ||
        (holds(person, "postStaffChannel") && staffGroupIds.includes(audience.groupId))
      );
    default:
      return audience satisfies never;
  }
}

/** May this person post some staff notice: to all staff, or to the staff groups they are in? */
export const mayPostToStaff = (person: Poster) =>
  holds(person, "postAllStaff") || holds(person, "postStaffChannel");

/** Only the office may mark a notice urgent; emergency texts go through Alerts. */
export const canMarkUrgent = (person: Poster) => holds(person, "sendAnnouncements");

/**
 * Read-all access includes old staff notices. It grants no right to manage them. Whoever wrote a
 * class notice may change it only while they are a teacher or send notices for the office (issue 1089).
 */
export function canChangeAnnouncement(
  person: Poster,
  announcement: Pick<Announcement, "authorId" | "audience">,
  staffGroupIds: readonly string[] = [],
) {
  if (
    isStaffNotice(announcement.audience) &&
    !canAnnounce(person, announcement.audience, undefined, staffGroupIds)
  )
    return false;
  if (holds(person, "changeAnnouncements")) return true;
  const { audience } = announcement;
  return (
    announcement.authorId === person.id &&
    (audience.scope !== "section" ||
      hasRole(person, "teacher") ||
      holds(person, "sendAnnouncements", audience.sectionId))
  );
}

/** Who sent a notice, as readers see it: the principal or the office by role on school and grade notices. */
export const postedAs = (author: Poster, audience: AnnouncementAudience) =>
  audience.scope === "section" || !holds(author, "sendAnnouncements")
    ? undefined
    : hasFullAccess(author)
      ? ("principal" as const)
      : ("office" as const);

/** A notice only staff get, so it keeps read marks (issue 470): all staff, a staff group, or a group's staff. */
export const isStaffNotice = (audience: AnnouncementAudience) =>
  audience.scope === "staff" ||
  audience.scope === "staffGroup" ||
  (audience.scope === "group" && audience.to === "staff");
