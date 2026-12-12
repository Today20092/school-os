import { createElement } from "react";
import { useTranslation } from "react-i18next";
import type { CalendarEvent } from "@school-os/contract";
import { Badge } from "@school-os/ui/components/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@school-os/ui/components/empty";
import { IconTile } from "@school-os/ui/components/icon-tile";
import { WorkKindIcon } from "@school-os/ui/components/work-kind";
import { eventKindIcon, workKindIcon } from "@school-os/ui/lib/icons";
import { cn } from "@school-os/ui/lib/utils";
import { firstShownOn, OTHER_TEACHERS_CAL_KEY, type Cal } from "../calendar-model.ts";
import { addDays, days, isoDate, parseLocal, sameDay, startOfWeek } from "../dates.ts";
import { useTimeLabel, type Formats } from "../formats.ts";

const MAX_CHIPS = 3;

export type ViewProps = {
  today: Date;
  start: Date;
  end: Date;
  onDay: (d: Date) => CalendarEvent[];
  calOf: (e: CalendarEvent) => Cal;
  fmt: Formats;
  onSelect: (e: CalendarEvent) => void;
  onOpenOtherTeachers: (events: CalendarEvent[]) => void;
  groupOtherTeachers: boolean;
};

export type CalendarItem =
  | { kind: "event"; event: CalendarEvent }
  | { kind: "otherTeachers"; events: CalendarEvent[] };

export function calendarItems(
  events: CalendarEvent[],
  calOf: (event: CalendarEvent) => Cal,
  groupOtherTeachers: boolean,
): CalendarItem[] {
  const otherTeachers: CalendarEvent[] = [];
  const items: CalendarItem[] = [];
  for (const event of events) {
    if (groupOtherTeachers && calOf(event).key === OTHER_TEACHERS_CAL_KEY) {
      otherTeachers.push(event);
    } else {
      items.push({ kind: "event", event });
    }
  }
  const firstOther = otherTeachers[0];
  if (firstOther) {
    const firstOtherIndex = items.findIndex(
      (item) => item.kind === "event" && events.indexOf(item.event) > events.indexOf(firstOther),
    );
    items.splice(firstOtherIndex < 0 ? items.length : firstOtherIndex, 0, {
      kind: "otherTeachers",
      events: otherTeachers,
    });
  }
  return items;
}

export function OtherTeachersButton({
  events,
  compact = false,
  onOpen,
}: {
  events: CalendarEvent[];
  compact?: boolean;
  onOpen: (events: CalendarEvent[]) => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={() => onOpen(events)}
      aria-label={t("calendar.otherTeachersSummary", { count: events.length })}
      className={cn(
        "flex w-full items-center gap-1 rounded-sm border-s-4 border-muted-foreground bg-muted px-1 py-0.5 text-start text-xs font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        compact && "truncate",
      )}
    >
      <span className="truncate">
        {t("calendar.otherTeachersSummary", { count: events.length })}
      </span>
    </button>
  );
}

// Event kinds are categories, so they get a shape, not a status hue. Work uses its work-kind shape.
const kindIcon = (e: CalendarEvent) =>
  e.workKind ? workKindIcon[e.workKind] : eventKindIcon[e.kind];

/** The event's kind as a tile. Exams are tests, so they get the strong tile like tests elsewhere. */
export function KindTile({ event, size }: { event: CalendarEvent; size?: "sm" | "md" }) {
  return event.workKind ? (
    <WorkKindIcon kind={event.workKind} size={size} />
  ) : (
    <IconTile
      icon={eventKindIcon[event.kind]}
      tone={event.kind === "exam" ? "strong" : "quiet"}
      size={size}
    />
  );
}

function Chip({
  event,
  calOf,
  fmt,
  onSelect,
}: Omit<
  ViewProps,
  "today" | "start" | "end" | "onDay" | "onOpenOtherTeachers" | "groupOtherTeachers"
> & { event: CalendarEvent }) {
  return (
    <button
      type="button"
      onClick={() => onSelect(event)}
      className={cn(
        "flex w-full gap-1 rounded-sm border-s-4 bg-muted px-1 py-0.5 text-start text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        calOf(event).border,
      )}
    >
      {createElement(kindIcon(event), {
        "aria-hidden": true,
        className: "mt-0.5 size-3 shrink-0 text-muted-foreground",
      })}
      {!event.allDay && (
        <span className="shrink-0 text-muted-foreground">
          {fmt.time.format(parseLocal(event.startsAt))}
        </span>
      )}
      {/* Own direction, so an English title in Arabic (or the reverse) cuts off at its end, not its start. */}
      <span dir="auto" className="min-w-0 truncate">
        {event.title}
      </span>
    </button>
  );
}

export function MonthView({
  today,
  cursor,
  start,
  end,
  onDay,
  calOf,
  fmt,
  onSelect,
  onOpenOtherTeachers,
  groupOtherTeachers,
  onOpenDay,
}: ViewProps & { cursor: Date; onOpenDay: (d: Date) => void }) {
  const { t } = useTranslation();
  const weekdays = days(startOfWeek(today), addDays(startOfWeek(today), 7));
  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <div aria-hidden="true" className="grid grid-cols-7 border-b bg-muted/50">
        {weekdays.map((d) => (
          <div
            key={d.getDay()}
            className="p-2 text-center text-xs font-medium text-muted-foreground"
          >
            {fmt.weekday.format(d)}
          </div>
        ))}
      </div>
      <ol className="grid grid-cols-7">
        {days(start, end).map((d) => {
          const list = onDay(d);
          const items = calendarItems(list, calOf, groupOtherTeachers);
          const extra = items.length - MAX_CHIPS;
          const outside = d.getMonth() !== cursor.getMonth();
          const isToday = sameDay(d, today);
          return (
            <li
              key={d.toDateString()}
              className={cn(
                "flex min-h-20 min-w-0 flex-col gap-1 border-e border-b p-1 nth-[7n]:border-e-0 sm:min-h-28",
                outside && "bg-muted/40",
              )}
            >
              <button
                type="button"
                onClick={() => onOpenDay(d)}
                aria-label={`${fmt.day.format(d)}, ${t("calendar.events", { count: list.length })}`}
                aria-current={isToday ? "date" : undefined}
                className={cn(
                  "grid size-7 place-items-center self-end rounded-full text-sm tabular-nums hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:self-start",
                  outside && "text-muted-foreground",
                  isToday && "bg-primary font-semibold text-primary-foreground hover:bg-primary/90",
                )}
              >
                {d.getDate()}
              </button>
              {/* Phone: coloured marks only; tapping the day opens its list. */}
              <div aria-hidden="true" className="flex flex-wrap gap-0.5 sm:hidden">
                {list.map((e) => (
                  <span key={e.id} className={cn("h-1.5 w-3 rounded-full", calOf(e).bg)} />
                ))}
              </div>
              <ul className="flex flex-col gap-0.5 max-sm:hidden">
                {items.slice(0, MAX_CHIPS).map((item) => (
                  <li key={item.kind === "event" ? item.event.id : "other-teachers"}>
                    {item.kind === "event" ? (
                      <Chip event={item.event} calOf={calOf} fmt={fmt} onSelect={onSelect} />
                    ) : (
                      <OtherTeachersButton
                        events={item.events}
                        compact
                        onOpen={onOpenOtherTeachers}
                      />
                    )}
                  </li>
                ))}
                {extra > 0 && (
                  <li>
                    <button
                      type="button"
                      onClick={() => onOpenDay(d)}
                      className="px-1 text-xs font-medium text-muted-foreground hover:text-foreground hover:underline"
                    >
                      {t("calendar.more", { count: extra })}
                    </button>
                  </li>
                )}
              </ul>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function WeekView({
  today,
  start,
  end,
  onDay,
  calOf,
  fmt,
  onSelect,
  onOpenOtherTeachers,
  groupOtherTeachers,
}: ViewProps) {
  return (
    <ol className="grid gap-2 sm:grid-cols-7">
      {days(start, end).map((d) => {
        const isToday = sameDay(d, today);
        return (
          <li
            key={d.toDateString()}
            className="flex min-w-0 flex-col gap-1 rounded-xl border bg-card p-2 sm:min-h-64"
          >
            <h3
              className={cn(
                "text-sm font-medium",
                isToday ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {fmt.weekday.format(d)}{" "}
              <span
                aria-current={isToday ? "date" : undefined}
                className={cn(
                  "inline-grid size-7 place-items-center rounded-full tabular-nums",
                  isToday && "bg-primary text-primary-foreground",
                )}
              >
                {d.getDate()}
              </span>
            </h3>
            <ul className="flex flex-col gap-1">
              {calendarItems(onDay(d), calOf, groupOtherTeachers).map((item) => (
                <li key={item.kind === "event" ? item.event.id : "other-teachers"}>
                  {item.kind === "event" ? (
                    <Chip event={item.event} calOf={calOf} fmt={fmt} onSelect={onSelect} />
                  ) : (
                    <OtherTeachersButton events={item.events} onOpen={onOpenOtherTeachers} />
                  )}
                </li>
              ))}
            </ul>
          </li>
        );
      })}
    </ol>
  );
}

/** The WIP list: days with something on, each a card of rows. A long event shows once, on its first day in range. */
export function AgendaView({
  today,
  start,
  end,
  calOf,
  fmt,
  onSelect,
  onDay,
  onOpenOtherTeachers,
  groupOtherTeachers,
}: ViewProps) {
  const { t } = useTranslation();
  const first = isoDate(start);
  const groups = days(start, end)
    .map((d) => ({ d, list: onDay(d).filter((e) => firstShownOn(e, isoDate(d), first)) }))
    .filter((g) => g.list.length > 0);
  if (groups.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{t("calendar.nothingSoon")}</EmptyTitle>
          <EmptyDescription>{t("calendar.nothingSoonHint")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <ol className="flex flex-col gap-6">
      {groups.map(({ d, list }) => (
        <li key={d.toDateString()} className="flex flex-col gap-2">
          <h3 className="font-heading font-semibold">
            {sameDay(d, today) ? `${t("calendar.todayPrefix")} · ` : ""}
            {fmt.day.format(d)}
          </h3>
          <EventList
            events={list}
            calOf={calOf}
            fmt={fmt}
            onSelect={onSelect}
            groupOtherTeachers={groupOtherTeachers}
            onOpenOtherTeachers={onOpenOtherTeachers}
          />
        </li>
      ))}
    </ol>
  );
}

export function EventList({
  events,
  calOf,
  fmt,
  onSelect,
  groupOtherTeachers = false,
  onOpenOtherTeachers,
}: {
  events: CalendarEvent[];
  calOf: (e: CalendarEvent) => Cal;
  fmt: Formats;
  onSelect: (e: CalendarEvent) => void;
  groupOtherTeachers?: boolean;
  onOpenOtherTeachers?: (events: CalendarEvent[]) => void;
}) {
  const { t } = useTranslation();
  const timeLabel = useTimeLabel(fmt);
  return (
    <ul className="flex max-h-[70vh] flex-col divide-y overflow-auto rounded-xl border bg-card">
      {calendarItems(events, calOf, groupOtherTeachers).map((item) => (
        <li key={item.kind === "event" ? item.event.id : "other-teachers"}>
          {item.kind === "otherTeachers" ? (
            <div className="p-2">
              {onOpenOtherTeachers && (
                <OtherTeachersButton events={item.events} onOpen={onOpenOtherTeachers} />
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onSelect(item.event)}
              className={cn(
                "flex w-full items-center gap-3 border-s-4 p-3 text-start hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
                calOf(item.event).border,
              )}
            >
              <span className="w-16 shrink-0 text-sm text-muted-foreground tabular-nums sm:w-20">
                {timeLabel(item.event)}
              </span>
              <KindTile event={item.event} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span dir="auto" className="font-medium">
                  {item.event.title}
                </span>
                <span className="truncate text-sm text-muted-foreground">
                  <bdi>{calOf(item.event).label}</bdi>
                </span>
              </span>
              <Badge variant="secondary">{t(`calendar.kind.${item.event.kind}`)}</Badge>
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
