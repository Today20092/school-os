// The "families" and "staff" choices for each group that isn't a class, for the announcement and memo
// audience lists (issues 509, 609).
import type { AnnouncementAudience } from "@school-os/contract";
import { useTranslation } from "react-i18next";

import { useAnnouncementGroups } from "../hooks.ts";

type To = "families" | "staff";

export const groupValue = (to: To, groupId: string) => `${to}-${groupId}`;

/** The group audience a list value stands for, or undefined when it is another kind of choice. */
export function chosenGroup(value: string) {
  for (const to of ["families", "staff"] as const)
    if (value.startsWith(`${to}-`))
      return {
        scope: "group",
        groupId: value.slice(to.length + 1),
        to,
      } satisfies AnnouncementAudience;
  return undefined;
}

/** `families` and `staff`: which halves this person may post to (canAnnounce). */
export function useGroupChoices(families: boolean, staff: boolean) {
  const { t } = useTranslation();
  const query = useAnnouncementGroups(families || staff);
  const halves = [...(families ? ["families" as const] : []), ...(staff ? ["staff" as const] : [])];
  const items = (query.isSuccess ? query.data : []).flatMap((g) =>
    halves.map((to) => ({
      value: groupValue(to, g.id),
      label: t(to === "staff" ? "announcements.groupStaff" : "announcements.groupFamilies", {
        group: g.name,
      }),
    })),
  );
  return { items, query };
}
