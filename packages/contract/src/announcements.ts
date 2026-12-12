import type { Announcement } from "./modules/announcements.ts";
import type { Audience, Person, Section } from "./schemas.ts";
import { holds } from "./abilities.ts";
import { isOffice, isPrincipal } from "./schemas.ts";

type Poster = Pick<Person, "id" | "roles" | "permissions">;

/**
 * Who may post to an audience: a class's teacher to that class, and anyone who sends announcements to
 * anything. Screens and the server share it. shortcut: fixed rule; becomes a school setting later.
 */
export function canAnnounce(
  person: Poster,
  audience: Audience,
  section?: Pick<Section, "id" | "teacherIds">,
) {
  if (holds(person, "sendAnnouncements")) return true;
  return (
    audience.scope === "section" &&
    section?.id === audience.sectionId &&
    section.teacherIds.includes(person.id)
  );
}

/** Only the office may mark a notice urgent; emergency texts go through Alerts. */
export const canMarkUrgent = (person: Poster) => holds(person, "sendAnnouncements");

/** The author changes or removes their own notice; the principal may remove any. */
export function canChangeAnnouncement(
  person: Poster,
  announcement: Pick<Announcement, "authorId">,
) {
  return announcement.authorId === person.id || holds(person, "changeAnnouncements");
}

/** Who sent a notice, as readers see it: the principal or the office by role on school and grade notices. */
export const postedAs = (author: Poster, audience: Audience) =>
  audience.scope === "section" || !isOffice(author)
    ? undefined
    : isPrincipal(author)
      ? ("principal" as const)
      : ("office" as const);
