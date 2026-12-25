import { createElement, useEffect, useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import type { CalendarEvent } from "@school-os/contract";
import { Badge } from "@school-os/ui/components/badge";
import { IconTile } from "@school-os/ui/components/icon-tile";
import { WorkKindIcon } from "@school-os/ui/components/work-kind";
import { eventKindIcon, workKindIcon } from "@school-os/ui/lib/icons";
import { cn } from "@school-os/ui/lib/utils";
import { calendarItems, endDay, startDay, type Cal, type CalendarItem } from "../calendar-model.ts";
import {
  addDays,
  days,
  isoDate,
  keyTarget,
  monthRange,
  parseLocal,
  sameDay,
  startOfWeek,
  weekGroup,
} from "../dates.ts";
import { useTimeLabel, type Formats } from "../formats.ts";

/** What a row of events needs, the same in List, under Month and in a pop-up. */
export type ListProps = {
  calOf: (e: CalendarEvent) => Cal;
  /** What it is, for which class, and for a parent which child. */
  about: (e: CalendarEvent) => string[];
  fmt: Formats;
  onSelect: (e: CalendarEvent) => void;
  /** Without it, every event is listed on its own. */
  onOpenOtherTeachers?: ((events: CalendarEvent[]) => void) | undefined;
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

const MAX_LINES = 2;
/** Short bars a phone's day has room for. */
const MAX_BARS = 3;
const STRIPES =
  "bg-[repeating-linear-gradient(135deg,transparent,transparent_6px,var(--muted)_6px,var(--muted)_12px)]";
const dayOff = (e: CalendarEvent) => e.kind === "holiday" && e.audience.scope === "school";
const itemKey = (item: CalendarItem) =>
  item.kind === "event" ? `${item.event.id}|${item.event.startsAt}` : "other-teachers";

/** Words only: the whole day is one button, and the list under the grid opens events. */
function Chip({
  event,
  calOf,
  fmt,
}: {
  event: CalendarEvent;
  calOf: ListProps["calOf"];
  fmt: Formats;
}) {
  return (
    <span
      className={cn(
        "flex w-full gap-1 rounded-sm border-s-4 bg-muted px-1 py-0.5 text-start text-xs",
        calOf(event).border,
      )}
    >
      {createElement(kindIcon(event), {
        "aria-hidden": true,
        className: "mt-0.5 size-3 shrink-0 text-muted-foreground @max-[50rem]:hidden",
      })}
      {!event.allDay && (
        <span className="shrink-0 text-muted-foreground @max-[40rem]:hidden">
          {fmt.time.format(parseLocal(event.startsAt))}
        </span>
      )}
      {/* Own direction, so an English title in Arabic (or the reverse) cuts off at its end, not its start. */}
      <span dir="auto" className={cn("min-w-0 truncate", event.calledOff && "line-through")}>
        {event.title}
      </span>
    </span>
  );
}

/** The month as a grid of day buttons with one tab stop; the arrows move the selected day. */
export function MonthView({
  today,
  selected,
  onDay,
  calOf,
  fmt,
  onSelectDay,
}: {
  today: Date;
  selected: Date;
  onDay: (d: Date) => CalendarEvent[];
  calOf: ListProps["calOf"];
  fmt: Formats;
  onSelectDay: (d: Date) => void;
}) {
  const { t, i18n } = useTranslation();
  const grid = useRef<HTMLOListElement>(null);
  /** A key moved the selection, so focus follows once that day is drawn. */
  const moved = useRef(false);
  const chosen = isoDate(selected);
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    grid.current?.querySelector<HTMLButtonElement>(`[data-day="${chosen}"]`)?.focus();
  }, [chosen]);
  const onKey = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const next = keyTarget(e.key, selected, i18n.dir() === "rtl");
    if (!next) return;
    e.preventDefault();
    moved.current = true;
    onSelectDay(next);
  };
  const { start, end } = monthRange(selected);
  const weekdays = days(startOfWeek(today), addDays(startOfWeek(today), 7));
  const comma = t("calendar.comma");
  return (
    // At large text seven columns can't fit a phone, so the grid scrolls inside itself (issue 894);
    // an `em` container query grows with the text size.
    <fieldset
      aria-label={fmt.month.format(selected)}
      className="@container min-w-0 overflow-x-auto rounded-xl border bg-card"
    >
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
      <ol ref={grid} className="grid grid-cols-7 large-text:@max-[13em]:min-w-[26rem]">
        {days(start, end).map((d) => {
          const iso = isoDate(d);
          const list = onDay(d);
          const off = list.some(dayOff);
          const items = calendarItems(
            list.filter((e) => !dayOff(e)),
            calOf,
          );
          const lines = off || items.length > MAX_LINES ? 1 : MAX_LINES;
          const extra = items
            .slice(lines)
            .reduce((n, item) => n + (item.kind === "event" ? 1 : item.events.length), 0);
          const outside = d.getMonth() !== selected.getMonth();
          const isToday = sameDay(d, today);
          const isSelected = iso === chosen;
          return (
            <li
              key={iso}
              className={cn(
                "relative min-w-0 border-e border-b nth-[7n]:border-e-0",
                outside && "bg-muted/40",
                off && STRIPES,
              )}
            >
              {/* The button covers the cell and the words sit beside it, so its name is what it says. */}
              <button
                type="button"
                data-day={iso}
                tabIndex={isSelected ? 0 : -1}
                aria-pressed={isSelected}
                aria-current={isToday ? "date" : undefined}
                aria-label={[
                  fmt.day.format(d),
                  t("calendar.events", { count: list.length }),
                  ...(off ? [t("calendar.kind.holiday")] : []),
                  ...(isToday ? [t("calendar.todayPrefix")] : []),
                ].join(comma)}
                onClick={() => onSelectDay(d)}
                onKeyDown={onKey}
                className={cn(
                  "absolute inset-0 size-full hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
                  isSelected && "ring-2 ring-primary ring-inset",
                )}
              />
              <div
                aria-hidden="true"
                className="pointer-events-none relative flex min-h-16 min-w-0 flex-col gap-1 p-1 text-start sm:min-h-24"
              >
                <span
                  className={cn(
                    "grid size-7 place-items-center self-center rounded-full text-sm tabular-nums large-text:max-w-full sm:self-start",
                    outside && "text-muted-foreground",
                    isToday && "bg-primary font-semibold text-primary-foreground",
                  )}
                >
                  {d.getDate()}
                </span>
                {off && (
                  <span className="text-center text-[0.65rem] leading-tight font-semibold sm:text-start sm:text-xs">
                    {t("calendar.kind.holiday")}
                  </span>
                )}
                {/* Phone: short bars only; the list under the grid gives the names. */}
                <span className="flex flex-wrap justify-center gap-0.5 sm:hidden">
                  {items.slice(0, MAX_BARS).map((item) => (
                    <span
                      key={itemKey(item)}
                      className={cn(
                        "h-1.5 w-3 rounded-full",
                        item.kind === "event" ? calOf(item.event).bg : "bg-muted-foreground",
                      )}
                    />
                  ))}
                  {items.length > MAX_BARS && (
                    <span className="w-full text-center text-[0.65rem] leading-none font-medium text-muted-foreground">
                      +{items.length - MAX_BARS}
                    </span>
                  )}
                </span>
                <span className="flex min-w-0 flex-col gap-0.5 max-sm:hidden">
                  {items.slice(0, lines).map((item) =>
                    item.kind === "event" ? (
                      <Chip key={itemKey(item)} event={item.event} calOf={calOf} fmt={fmt} />
                    ) : (
                      <span
                        key={itemKey(item)}
                        className="truncate rounded-sm border-s-4 border-muted-foreground bg-muted px-1 py-0.5 text-xs"
                      >
                        {t("calendar.otherTeachersSummary", { count: item.events.length })}
                      </span>
                    ),
                  )}
                  {extra > 0 && (
                    <span className="px-1 text-xs font-medium text-muted-foreground">
                      {t("calendar.more", { count: extra })}
                    </span>
                  )}
                </span>
              </div>
            </li>
          );
        })}
      </ol>
    </fieldset>
  );
}

/** One day's heading and its rows. */
function Day({
  day,
  today,
  events,
  ...list
}: ListProps & { day: string; today: Date; events: CalendarEvent[] }) {
  const { t } = useTranslation();
  const date = parseLocal(day);
  return (
    <li className="flex flex-col gap-2">
      <h4
        className="text-sm font-semibold"
        aria-current={sameDay(date, today) ? "date" : undefined}
      >
        {sameDay(date, today) && <Badge className="me-2">{t("calendar.todayPrefix")}</Badge>}
        {list.fmt.day.format(date)}
      </h4>
      <EventList events={events} {...list} />
    </li>
  );
}

const GROUPS = ["thisWeek", "nextWeek", "later"] as const;

/** "Coming up": days with something on, under This week, Next week and Later. */
export function ComingUp({
  byDay,
  today,
  ...list
}: ListProps & { byDay: [string, CalendarEvent[]][]; today: Date }) {
  const { t } = useTranslation();
  return GROUPS.map((group) => {
    const inGroup = byDay.filter(([day]) => weekGroup(parseLocal(day), today) === group);
    if (inGroup.length === 0) return null;
    return (
      <section key={group} aria-labelledby={`coming-${group}`} className="flex flex-col gap-4">
        <h3 id={`coming-${group}`} className="font-heading text-base font-bold">
          {t(`calendar.list.${group}`)}
        </h3>
        <ol className="flex flex-col gap-4">
          {inGroup.map(([day, events]) => (
            <Day key={day} day={day} events={events} today={today} {...list} />
          ))}
        </ol>
      </section>
    );
  });
}

/** What "Show earlier events" opens. */
export function Earlier({
  byDay,
  today,
  ...list
}: ListProps & { byDay: [string, CalendarEvent[]][]; today: Date }) {
  const { t } = useTranslation();
  return (
    <section aria-labelledby="coming-earlier" className="flex flex-col gap-4">
      <h3 id="coming-earlier" className="font-heading text-base font-bold">
        {t("calendar.list.earlier")}
      </h3>
      {byDay.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("calendar.list.noEarlier")}</p>
      )}
      <ol className="flex flex-col gap-4">
        {byDay.map(([day, events]) => (
          <Day key={day} day={day} events={events} today={today} {...list} />
        ))}
      </ol>
    </section>
  );
}

export function EventList({
  events,
  calOf,
  about,
  fmt,
  onSelect,
  onOpenOtherTeachers,
}: ListProps & { events: CalendarEvent[] }) {
  const { t } = useTranslation();
  const timeLabel = useTimeLabel(fmt);
  const items: CalendarItem[] = onOpenOtherTeachers
    ? calendarItems(events, calOf)
    : events.map((event) => ({ kind: "event", event }));
  return (
    <ul className="flex flex-col divide-y overflow-hidden rounded-xl border bg-card">
      {items.map((item) => (
        <li key={itemKey(item)}>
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
              <KindTile event={item.event} />
              <span className="flex min-w-0 flex-1 flex-col large-text:basis-full large-text:break-words">
                <span
                  dir="auto"
                  className={cn("font-medium", item.event.calledOff && "line-through")}
                >
                  {item.event.title}
                </span>
                <span className="text-sm text-muted-foreground">
                  {[
                    // Over several days, its days say more than "All day".
                    ...(startDay(item.event) === endDay(item.event)
                      ? // The day heading says when; "All day" on every due date is noise.
                        item.event.allDay
                        ? []
                        : [timeLabel(item.event)]
                      : [
                          ...(item.event.allDay ? [] : [timeLabel(item.event)]),
                          fmt.span.formatRange(
                            parseLocal(item.event.startsAt),
                            parseLocal(item.event.endsAt),
                          ),
                        ]),
                    ...about(item.event),
                  ].map((part, i) => (
                    <span key={part}>
                      {i > 0 && " · "}
                      <bdi>{part}</bdi>
                    </span>
                  ))}
                </span>
              </span>
              {item.event.calledOff && <Badge variant="warning">{t("calendar.calledOff")}</Badge>}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
