import { Link, type LinkProps } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import { IconTile } from "@school-os/ui/components/icon-tile";
import { PageSection } from "@school-os/ui/components/page";
import { WorkKindIcon } from "@school-os/ui/components/work-kind";
import { longDate, relativeDay, time } from "@school-os/ui/lib/format";
import { eventKindIcon } from "@school-os/ui/lib/icons";

import { useMe } from "../hooks.ts";
import { About, useFamily } from "./family.tsx";

/** Rows shown before "Show all", so the rest of Home stays near. */
const SHOWN = 8;

type Item = {
  id: string;
  /** School-local wall time, for its place in the week. */
  at: string;
  who: string;
  icon: ReactNode;
  title: ReactNode;
  detail: ReactNode;
  link: LinkProps;
};

/** A parent's "Coming up": every child's work and events of the next week, by day. */
export default function FamilyWeek() {
  const { t } = useTranslation();
  const { today } = useMe();
  const { data, shown, shows, who } = useFamily();
  const [all, setAll] = useState(false);

  const items: Item[] = data.events.flatMap(({ event: e, studentIds }) =>
    shows(studentIds)
      ? [
          {
            id: e.id,
            // One that began earlier is still on today.
            at: e.startsAt < today ? today : e.allDay ? e.startsAt.slice(0, 10) : e.startsAt,
            who: e.ownerId ? t("home.family.you") : who(studentIds),
            icon: <IconTile icon={eventKindIcon[e.kind]} />,
            title: <span className={e.calledOff && "line-through"}>{e.title}</span>,
            detail: (
              <>
                <span className="sr-only">{t(`calendar.kind.${e.kind}`)}: </span>
                {e.calledOff && `${t("calendar.calledOff")} · `}
                {e.allDay ? t("calendar.allDay") : time(e.startsAt)}
              </>
            ),
            link: { to: "/calendar", search: { event: e.id, date: e.startsAt.slice(0, 10) } },
          },
        ]
      : [],
  );
  for (const { student, home } of shown)
    for (const { lineItem, section } of home.work?.due ?? [])
      items.push({
        id: `${student.id}-${lineItem.id}`,
        at: lineItem.dueAt,
        who: who([student.id]),
        icon: <WorkKindIcon kind={lineItem.kind} />,
        title: lineItem.title,
        detail: (
          <>
            {t(`work.kind.${lineItem.kind}`)} · <bdi>{section.courseName}</bdi>
          </>
        ),
        link: {
          to: "/work/$assignmentId",
          params: { assignmentId: lineItem.id },
          search: { student: student.id },
        },
      });
  items.sort((a, b) => a.at.localeCompare(b.at));
  const visible = all ? items : items.slice(0, SHOWN);
  const days = [...new Set(visible.map((i) => i.at.slice(0, 10)))];

  return (
    <PageSection title={t("home.comingUp")}>
      {items.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("home.family.quietWeek")}</p>
      )}
      {days.map((day) => (
        <div key={day} className="flex flex-col gap-2">
          <h3 className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <span className="font-medium">{longDate(day)}</span>
            <span className="text-muted-foreground">{relativeDay(day, today)}</span>
          </h3>
          <ul className="@container flex flex-col divide-y overflow-hidden rounded-xl border bg-card">
            {visible
              .filter((i) => i.at.startsWith(day))
              .map((i) => (
                <li key={i.id}>
                  <Link
                    {...i.link}
                    className="flex min-h-11 items-center gap-3 p-3 outline-none large-text:@max-[12em]:flex-wrap hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    {i.icon}
                    <span className="flex min-w-0 flex-1 flex-col wrap-anywhere large-text:@max-[12em]:basis-full">
                      <span className="font-medium">
                        <About who={i.who}>{i.title}</About>
                      </span>
                      <span className="text-sm text-muted-foreground">{i.detail}</span>
                    </span>
                    <ChevronRightIcon
                      className="size-4 shrink-0 text-muted-foreground large-text:@max-[12em]:hidden rtl:rotate-180"
                      aria-hidden
                    />
                  </Link>
                </li>
              ))}
          </ul>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        {items.length > SHOWN && (
          <Button
            variant="ghost"
            size="sm"
            className="max-sm:min-h-11"
            aria-expanded={all}
            onClick={() => setAll(!all)}
          >
            {all ? t("home.links.showFewer") : t("home.links.showAll", { count: items.length })}
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="max-sm:min-h-11"
          render={<Link to="/calendar" />}
        >
          {t("home.family.calendar")}
        </Button>
      </div>
    </PageSection>
  );
}
