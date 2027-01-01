import { createElement } from "react";
import { useTranslation } from "react-i18next";
import type { CalendarEvent } from "@school-os/contract";
import { Badge } from "@school-os/ui/components/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@school-os/ui/components/empty";
import { IconTile } from "@school-os/ui/components/icon-tile";
import { WorkKindIcon } from "@school-os/ui/components/work-kind";
import { eventKindIcon, workKindIcon } from "@school-os/ui/lib/icons";
import { cn } from "@school-os/ui/lib/utils";
import { calendarItems, firstShownOn, type Cal, type CalendarItem } from "../calendar-model.ts";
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
};

function OtherTeachersButton({
  events,
  onOpen,
}: {
  events: CalendarEvent[];
  onOpen: (events: CalendarEvent[]) => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={() => onOpen(events)}
      className="w-full rounded-sm border-s-4 border-muted-foreground bg-muted px-1 py-0.5 text-start text-xs font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {t("calendar.otherTeachersSummary", { count: events.length })}
    </button>
  );
}

// Event kinds are categories, so they get a shape, not a status hue. Work uses its work-kind shape.
const kindIcon = (e: CalendarEvent) =>
  e.workKind ? workKindIcon[e.workKind] : eventKindIcon[e.kind];

/** The event's kind as a tile. Exams are tests, so they get the same tile as tests elsewhere. */
export function KindTile({ event, size }: { event: CalendarEvent; size?: "sm" | "md" }) {
  return event.workKind ? (
    <WorkKindIcon kind={event.workKind} size={size} />
  ) : (
    <IconTile
      icon={eventKindIcon[event.kind]}
      tone={event.kind === "exam" ? "medium" : "quiet"}
      size={size}
    />
  );
}

function Chip({
  event,
  calOf,
  fmt,
  onSelect,
}: Omit<ViewProps, "today" | "start" | "end" | "onDay" | "onOpenOtherTeachers"> & {
  event: CalendarEvent;
}) {
  const { t } = useTranslation();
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
      {/* A narrow chip has no room for the words; the line through says it to the eye. */}
      {event.calledOff && <span className="sr-only">{t("calendar.calledOff")}: </span>}
      {/* Own direction, so an English title in Arabic (or the reverse) cuts off at its end, not its start. */}
      <span dir="auto" className={cn("min-w-0 truncate", event.calledOff && "line-through")}>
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
  onOpenDay,
}: ViewProps & { cursor: Date; onOpenDay: (d: Date) => void }) {
  const { t } = useTranslation();
  const weekdays = days(startOfWeek(today), addDays(startOfWeek(today), 7));
  return (
    // At large text seven columns can't fit a phone, so the grid scrolls inside itself (issue 894);
    // an `em` container query grows with the text size. Its day buttons make it reachable by keyboard.
    <div className="@container overflow-x-auto rounded-xl border bg-card">
      <div
        aria-hidden="true"
        className="grid grid-cols-7 border-b bg-muted/50 large-text:@max-[13em]:min-w-[26rem]"
      >
        {weekdays.map((d) => (
          <div
            key={d.getDay()}
            className="p-2 text-center text-xs font-medium text-muted-foreground"
          >
            {fmt.weekday.format(d)}
          </div>
        ))}
      </div>
      <ol className="grid grid-cols-7 large-text:@max-[13em]:min-w-[26rem]">
        {days(start, end).map((d) => {
          const list = onDay(d);
          const items = calendarItems(list, calOf);
          const extra = items
            .slice(MAX_CHIPS)
            .reduce((n, item) => n + (item.kind === "event" ? 1 : item.events.length), 0);
          const outside = d.getMonth() !== cursor.getMonth();
          const isToday = sameDay(d, today);
          const isSelected = sameDay(d, cursor);
          const label = `${fmt.day.format(d)}, ${t("calendar.events", { count: list.length })}`;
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
                aria-label={isSelected ? `${label}, ${t("calendar.selectedDate")}` : label}
                aria-current={isToday ? "date" : undefined}
                className={cn(
                  "relative grid size-7 place-items-center large-text:max-w-full self-end rounded-full text-sm tabular-nums hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:self-start",
                  outside && "text-muted-foreground",
                  isSelected &&
                    "bg-primary font-semibold text-primary-foreground hover:bg-primary/90",
                  isToday &&
                    "after:pointer-events-none after:absolute after:bottom-px after:size-[3px] after:rounded-full after:bg-primary",
                  isToday && isSelected && "after:bg-primary-foreground",
                )}
              >
                {d.getDate()}
              </button>
              {/* Phone: coloured marks only; tapping the day opens its list. */}
              <div aria-hidden="true" className="flex flex-wrap gap-0.5 sm:hidden">
                {items.map((item) => (
                  <span
                    key={item.kind === "event" ? item.event.id : "other-teachers"}
                    className={cn(
                      "h-1.5 w-3 rounded-full",
                      item.kind === "event" ? calOf(item.event).bg : "bg-muted-foreground",
                    )}
                  />
                ))}
              </div>
              <ul className="flex flex-col gap-0.5 max-sm:hidden">
                {items.slice(0, MAX_CHIPS).map((item) => (
                  <li key={item.kind === "event" ? item.event.id : "other-teachers"}>
                    {item.kind === "event" ? (
                      <Chip event={item.event} calOf={calOf} fmt={fmt} onSelect={onSelect} />
                    ) : (
                      <OtherTeachersButton events={item.events} onOpen={onOpenOtherTeachers} />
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
                  "inline-grid size-7 place-items-center large-text:max-w-full rounded-full tabular-nums",
                  isToday && "bg-primary text-primary-foreground",
                )}
              >
                {d.getDate()}
              </span>
            </h3>
            <ul className="flex flex-col gap-1">
              {calendarItems(onDay(d), calOf).map((item) => (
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
          <h3 className="font-heading font-bold">
            {sameDay(d, today) ? `${t("calendar.todayPrefix")} · ` : ""}
            {fmt.day.format(d)}
          </h3>
          <EventList
            events={list}
            calOf={calOf}
            fmt={fmt}
            onSelect={onSelect}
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
  onOpenOtherTeachers,
}: {
  events: CalendarEvent[];
  calOf: (e: CalendarEvent) => Cal;
  fmt: Formats;
  onSelect: (e: CalendarEvent) => void;
  /** Without it, every event is listed on its own. */
  onOpenOtherTeachers?: (events: CalendarEvent[]) => void;
}) {
  const { t } = useTranslation();
  const timeLabel = useTimeLabel(fmt);
  const items: CalendarItem[] = onOpenOtherTeachers
    ? calendarItems(events, calOf)
    : events.map((event) => ({ kind: "event", event }));
  return (
    <ul className="flex flex-col divide-y overflow-hidden rounded-xl border bg-card">
      {items.map((item) => (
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
                "flex w-full items-center gap-3 border-s-4 p-3 text-start large-text:flex-wrap hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
                calOf(item.event).border,
              )}
            >
              <span className="w-16 shrink-0 text-sm text-muted-foreground tabular-nums sm:w-20">
                {timeLabel(item.event)}
              </span>
              <KindTile event={item.event} />
              <span className="flex min-w-0 flex-1 flex-col large-text:basis-full large-text:break-words">
                <span
                  dir="auto"
                  className={cn("font-medium", item.event.calledOff && "line-through")}
                >
                  {item.event.title}
                </span>
                <span className="truncate text-sm text-muted-foreground large-text:whitespace-normal">
                  <bdi>{calOf(item.event).label}</bdi>
                </span>
              </span>
              {item.event.calledOff ? (
                <Badge variant="warning">{t("calendar.calledOff")}</Badge>
              ) : (
                <Badge variant="secondary">{t(`calendar.kind.${item.event.kind}`)}</Badge>
              )}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
