import { useTranslation } from "react-i18next";
import { PageSection } from "@school-os/ui/components/page";

import { useMe } from "../hooks.ts";
import { AnnouncementList } from "./announcement-list.tsx";
import { useFamily } from "./family.tsx";

/** The newest announcements for these children, less today's urgent ones: those are in "Needs you". */
export default function FamilyNews() {
  const { t } = useTranslation();
  const { today } = useMe();
  const { data, shows, who } = useFamily();
  const idsOf = new Map(data.news.map((n) => [n.announcement.id, n.studentIds]));
  return (
    <PageSection title={t("home.announcements")}>
      <AnnouncementList
        quiet
        items={data.news.flatMap(({ announcement: a, studentIds }) =>
          shows(studentIds) && !(a.urgent && a.publishedAt.startsWith(today)) ? [a] : [],
        )}
        about={(a) => who(idsOf.get(a.id) ?? [])}
        today={today}
      />
    </PageSection>
  );
}
