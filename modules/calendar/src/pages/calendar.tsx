import { Link } from "@tanstack/react-router";
import { hasRole } from "@school-os/contract";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  PlusIcon,
  RssIcon,
  CalendarPlusIcon,
} from "lucide-react";
import { createElement, useId, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { arSA, enUS } from "react-day-picker/locale";
import type {
  CalendarEvent,
  ClassColor,
  FeedSettings,
  Person,
  Role,
  SectionId,
} from "@school-os/contract";
import { ErrorText } from "@school-os/ui/components/error-text";
import { WorkKindIcon } from "@school-os/ui/components/work-kind";
import { Badge } from "@school-os/ui/components/badge";
import { IconTile } from "@school-os/ui/components/icon-tile";
import { Button, buttonVariants } from "@school-os/ui/components/button";
import { Calendar } from "@school-os/ui/components/calendar";
import { Checkbox } from "@school-os/ui/components/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@school-os/ui/components/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@school-os/ui/components/empty";
import { Field, FieldGroup, FieldLabel } from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import { Page, PageHeader, PageSection } from "@school-os/ui/components/page";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@school-os/ui/components/select";
import { Skeleton } from "@school-os/ui/components/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@school-os/ui/components/toggle-group";
import { eventKindIcon, workKindIcon } from "@school-os/ui/lib/icons";
import { tint } from "@school-os/ui/lib/tint";
import { cn } from "@school-os/ui/lib/utils";
import {
  addDays,
  days,
  isoDate,
  parseLocal,
  sameDay,
  startOfWeek,
  step,
  viewRange,
} from "../dates.ts";
import type { View } from "../dates.ts";
import {
  useAddPersonalEvent,
  useCalendarEvents,
  useCalendarFeedLink,
  useCalendarFile,
  useCalendarSections,
  useFeedSettings,
  useMe,
  useResetCalendarFeed,
  useSetFeedSettings,
} from "../hooks.ts";

const MAX_CHIPS = 3;
const TINTS: ClassColor[] = ["blue", "teal", "green", "amber", "rose", "violet"];
const VIEW_KEY = "calendar-view";

/** One checkbox in the sidebar: a class, a child (for parents), school events or personal events. */
type Cal = { key: string; label: string; bg: string; border: string };

function storedView(): View | undefined {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    return v === "month" || v === "week" || v === "agenda" ? v : undefined;
  } catch {
    return undefined;
  }
}
function storeView(v: View) {
  try {
    localStorage.setItem(VIEW_KEY, v);
  } catch {
    // Storage can be blocked; the choice lasts for this visit only.
  }
}

/** Date and time formats in the active language, with Western digits so dates match what the school prints. */
function useFormats() {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  return useMemo(() => {
    const locale = lang === "ar" ? "ar-u-nu-latn" : "en-US";
    const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, o);
    return {
      month: f({ month: "long", year: "numeric" }),
      range: f({ month: "short", day: "numeric", year: "numeric" }),
      weekday: f({ weekday: "short" }),
      day: f({ weekday: "long", month: "long", day: "numeric" }),
      date: f({ month: "short", day: "numeric" }),
      time: f({ hour: "numeric", minute: "2-digit" }),
    };
  }, [lang]);
}
type Formats = ReturnType<typeof useFormats>;

const startDay = (e: CalendarEvent) => e.startsAt.slice(0, 10);
const endDay = (e: CalendarEvent) => e.endsAt.slice(0, 10);

/** `eventId` and `date` open one event, for links from other screens. */
export function CalendarPage({
  eventId,
  date,
}: { eventId?: string | undefined; date?: string | undefined } = {}) {
  const { t, i18n } = useTranslation();
  const fmt = useFormats();
  const me = useMe();
  const staff = hasRole(me.person, "teacher") || hasRole(me.person, "admin");
  const [view, setView] = useState<View>(() => storedView() ?? (staff ? "month" : "agenda"));
  const today = parseLocal(me.today);
  const [cursor, setCursor] = useState(() => (date ? parseLocal(date) : today));
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [picked, setSelected] = useState<CalendarEvent | null>(null);
  const [linkedId, setLinkedId] = useState(eventId);
  const [openDay, setOpenDay] = useState<Date | null>(null);
  const [adding, setAdding] = useState(false);

  const { start, end } = viewRange(view, cursor);
  const events = useCalendarEvents(isoDate(start), isoDate(addDays(end, -1)));
  const sections = useCalendarSections();

  const given = (p: Person) => (i18n.language === "ar" && p.arabicGivenName) || p.givenName;
  const tinted = (i: number) => tint[TINTS[i % TINTS.length] ?? "blue"];
  // A parent filters by child; everyone else by class.
  const byChild = hasRole(me.person, "parent");
  const schoolCal: Cal = {
    key: "school",
    label: t("calendar.calendars.school"),
    bg: "bg-muted-foreground",
    border: "border-muted-foreground",
  };
  const cals: Cal[] = [
    ...(byChild
      ? me.students.map((s) => ({ key: `student:${s.id}`, label: given(s) }))
      : (sections.data ?? []).map((s) => ({ key: `section:${s.id}`, label: s.courseName }))
    ).map((c, i) => ({ ...c, bg: tinted(i).bg, border: tinted(i).border })),
    schoolCal,
    {
      key: "personal",
      label: t("calendar.calendars.personal"),
      bg: "bg-foreground",
      border: "border-foreground",
    },
  ];
  const calByKey = new Map(cals.map((c) => [c.key, c]));

  /** The calendars an event belongs to. A class test for two of a parent's children is on both. */
  const keysOf = (e: CalendarEvent): string[] => {
    if (e.ownerId) return ["personal"];
    const a = e.audience;
    if (a.scope === "section") {
      if (!byChild) return [`section:${a.sectionId}`];
      const kids = sections.data?.find((s) => s.id === a.sectionId)?.studentIds ?? [];
      return kids.length ? kids.map((id) => `student:${id}`) : ["school"];
    }
    if (a.scope === "grade" && byChild) {
      const kids = me.students.filter((s) => s.gradeLevel === a.gradeLevel);
      if (kids.length) return kids.map((s) => `student:${s.id}`);
    }
    return ["school"];
  };
  const selected = picked ?? events.data?.find((e) => e.id === linkedId) ?? null;
  const calOf = (e: CalendarEvent) => calByKey.get(keysOf(e)[0] ?? "school") ?? schoolCal;
  const visible = (events.data ?? []).filter((e) => keysOf(e).some((k) => !hidden.has(k)));
  const onDay = (d: Date) => {
    const iso = isoDate(d);
    return visible.filter((e) => startDay(e) <= iso && iso <= endDay(e));
  };

  const title =
    view === "month" ? fmt.month.format(cursor) : fmt.range.formatRange(start, addDays(end, -1));

  const toggle = (key: string, on: boolean) =>
    setHidden((h) => {
      const next = new Set(h);
      if (on) next.delete(key);
      else next.add(key);
      return next;
    });

  const viewProps = { today, start, end, onDay, calOf, fmt, onSelect: setSelected };

  return (
    <Page>
      <PageHeader
        title={t("calendar.title")}
        actions={
          <Button onClick={() => setAdding(true)}>
            <PlusIcon data-icon="inline-start" aria-hidden="true" />
            {t("calendar.newEvent.button")}
          </Button>
        }
      />
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <section aria-labelledby="calendar-range" className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={() => setCursor(today)}>
              {t("calendar.today")}
            </Button>
            <div className="flex">
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("calendar.previous")}
                onClick={() => setCursor((c) => step(view, c, -1))}
              >
                <ChevronLeftIcon aria-hidden="true" className="rtl:rotate-180" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("calendar.next")}
                onClick={() => setCursor((c) => step(view, c, 1))}
              >
                <ChevronRightIcon aria-hidden="true" className="rtl:rotate-180" />
              </Button>
            </div>
            <h2
              id="calendar-range"
              aria-live="polite"
              className="me-auto font-heading text-lg font-semibold"
            >
              {title}
            </h2>
            <ToggleGroup
              aria-label={t("calendar.view.label")}
              variant="outline"
              value={[view]}
              onValueChange={(v: unknown[]) => {
                const next = v[0];
                if (next === "month" || next === "week" || next === "agenda") {
                  setView(next);
                  storeView(next);
                }
              }}
            >
              <ToggleGroupItem value="month">{t("calendar.view.month")}</ToggleGroupItem>
              <ToggleGroupItem value="week">{t("calendar.view.week")}</ToggleGroupItem>
              <ToggleGroupItem value="agenda">{t("calendar.view.agenda")}</ToggleGroupItem>
            </ToggleGroup>
          </div>

          {events.isPending ? (
            <Skeleton aria-busy="true" aria-label={t("calendar.loading")} className="h-[32rem]" />
          ) : events.isError ? (
            <p role="alert">{t("calendar.loadFailed")}</p>
          ) : view === "month" ? (
            <MonthView {...viewProps} cursor={cursor} onOpenDay={setOpenDay} />
          ) : view === "week" ? (
            <WeekView {...viewProps} />
          ) : (
            <AgendaView {...viewProps} />
          )}
        </section>

        <aside aria-label={t("calendar.calendars.title")} className="flex flex-col gap-8">
          <Calendar
            mode="single"
            className="mx-auto max-lg:hidden"
            locale={i18n.language === "ar" ? arSA : enUS}
            dir={i18n.dir()}
            numerals="latn"
            weekStartsOn={0}
            selected={cursor}
            onSelect={(d: Date | undefined) => d && setCursor(d)}
            month={cursor}
            onMonthChange={(m: Date) => setCursor(m)}
            required
          />
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 font-heading font-semibold">
              {t("calendar.calendars.title")}
            </legend>
            {cals.map(({ key, label, bg }) => (
              <label key={key} className="flex items-center gap-2 text-sm">
                <Checkbox checked={!hidden.has(key)} onCheckedChange={(on) => toggle(key, on)} />
                <span aria-hidden="true" className={cn("size-3 shrink-0 rounded-full", bg)} />
                <bdi>{label}</bdi>
              </label>
            ))}
          </fieldset>
          <AddToCalendar />
          {hasRole(me.person, "admin") && me.person.permissions.includes("principal") && (
            <FeedSwitches />
          )}
        </aside>
      </div>

      <EventDialog
        event={selected}
        calOf={calOf}
        fmt={fmt}
        staff={staff}
        onClose={() => {
          setSelected(null);
          setLinkedId(undefined);
        }}
      />
      <DayDialog
        day={openDay}
        events={openDay ? onDay(openDay) : []}
        calOf={calOf}
        fmt={fmt}
        onClose={() => setOpenDay(null)}
        onSelect={(e) => {
          setOpenDay(null);
          setSelected(e);
        }}
      />
      <AddEventDialog
        open={adding}
        defaultDay={cursor}
        onClose={(saved) => {
          setAdding(false);
          if (saved) setCursor(saved);
        }}
      />
    </Page>
  );
}

type ViewProps = {
  today: Date;
  start: Date;
  end: Date;
  onDay: (d: Date) => CalendarEvent[];
  calOf: (e: CalendarEvent) => Cal;
  fmt: Formats;
  onSelect: (e: CalendarEvent) => void;
};

function useTimeLabel(fmt: Formats) {
  const { t } = useTranslation();
  return (e: CalendarEvent) =>
    e.allDay ? t("calendar.allDay") : fmt.time.format(parseLocal(e.startsAt));
}

// Event kinds are categories, so they get a shape, not a status hue. Work uses its work-kind shape.
const kindIcon = (e: CalendarEvent) =>
  e.workKind ? workKindIcon[e.workKind] : eventKindIcon[e.kind];

/** The event's kind as a tile. Exams are tests, so they get the strong tile like tests elsewhere. */
function KindTile({ event, size }: { event: CalendarEvent; size?: "sm" | "md" }) {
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
}: Omit<ViewProps, "today" | "start" | "end" | "onDay"> & { event: CalendarEvent }) {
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

function MonthView({
  today,
  cursor,
  start,
  end,
  onDay,
  calOf,
  fmt,
  onSelect,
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
          const extra = list.length - MAX_CHIPS;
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
                {list.slice(0, MAX_CHIPS).map((e) => (
                  <li key={e.id}>
                    <Chip event={e} calOf={calOf} fmt={fmt} onSelect={onSelect} />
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

function WeekView({ today, start, end, onDay, calOf, fmt, onSelect }: ViewProps) {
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
              {onDay(d).map((e) => (
                <li key={e.id}>
                  <Chip event={e} calOf={calOf} fmt={fmt} onSelect={onSelect} />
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
function AgendaView({ today, start, end, calOf, fmt, onSelect, onDay }: ViewProps) {
  const { t } = useTranslation();
  const first = isoDate(start);
  const groups = days(start, end)
    .map((d) => ({
      d,
      list: onDay(d).filter((e) => (startDay(e) < first ? first : startDay(e)) === isoDate(d)),
    }))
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
          <EventList events={list} calOf={calOf} fmt={fmt} onSelect={onSelect} />
        </li>
      ))}
    </ol>
  );
}

function EventList({
  events,
  calOf,
  fmt,
  onSelect,
}: {
  events: CalendarEvent[];
  calOf: (e: CalendarEvent) => Cal;
  fmt: Formats;
  onSelect: (e: CalendarEvent) => void;
}) {
  const { t } = useTranslation();
  const timeLabel = useTimeLabel(fmt);
  return (
    <ul className="flex flex-col divide-y overflow-hidden rounded-xl border bg-card">
      {events.map((e) => (
        <li key={e.id}>
          <button
            type="button"
            onClick={() => onSelect(e)}
            className={cn(
              "flex w-full items-center gap-3 border-s-4 p-3 text-start hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
              calOf(e).border,
            )}
          >
            <span className="w-16 shrink-0 text-sm text-muted-foreground tabular-nums sm:w-20">
              {timeLabel(e)}
            </span>
            <KindTile event={e} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span dir="auto" className="font-medium">
                {e.title}
              </span>
              <span className="truncate text-sm text-muted-foreground">
                <bdi>{calOf(e).label}</bdi>
              </span>
            </span>
            <Badge variant="secondary">{t(`calendar.kind.${e.kind}`)}</Badge>
          </button>
        </li>
      ))}
    </ul>
  );
}

function EventDialog({
  event,
  calOf,
  fmt,
  staff,
  onClose,
}: {
  event: CalendarEvent | null;
  calOf: (e: CalendarEvent) => Cal;
  fmt: Formats;
  staff: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const timeLabel = useTimeLabel(fmt);
  const when = (e: CalendarEvent) =>
    startDay(e) !== endDay(e)
      ? fmt.range.formatRange(parseLocal(startDay(e)), parseLocal(endDay(e)))
      : `${fmt.day.format(parseLocal(e.startsAt))}, ${timeLabel(e)}`;
  return (
    <Dialog open={event !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        {event && (
          <>
            <DialogHeader>
              <DialogTitle dir="auto">{event.title}</DialogTitle>
              <DialogDescription className="flex items-center gap-2">
                <KindTile event={event} size="sm" />
                {t(`calendar.kind.${event.kind}`)}
              </DialogDescription>
            </DialogHeader>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted-foreground">{t("calendar.detail.when")}</dt>
              <dd>
                <time dateTime={event.startsAt}>{when(event)}</time>
              </dd>
              <dt className="text-muted-foreground">{t("calendar.detail.calendar")}</dt>
              <dd className="flex items-center gap-2">
                <span aria-hidden="true" className={cn("size-3 rounded-full", calOf(event).bg)} />
                <bdi>{calOf(event).label}</bdi>
              </dd>
              {event.audience.scope === "section" && (
                <>
                  <dt className="text-muted-foreground">{t("calendar.detail.class")}</dt>
                  <dd>
                    {/* Staff open the class; families see it on their Grades page. */}
                    {staff ? (
                      <Link
                        to="/classes/$sectionId"
                        params={{ sectionId: event.audience.sectionId }}
                        className="font-medium underline underline-offset-4"
                      >
                        {t("calendar.detail.openClass")}
                      </Link>
                    ) : (
                      <Link to="/grades" className="font-medium underline underline-offset-4">
                        {t("calendar.detail.seeGrades")}
                      </Link>
                    )}
                  </dd>
                </>
              )}
            </dl>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function DayDialog({
  day,
  events,
  calOf,
  fmt,
  onClose,
  onSelect,
}: {
  day: Date | null;
  events: CalendarEvent[];
  calOf: (e: CalendarEvent) => Cal;
  fmt: Formats;
  onClose: () => void;
  onSelect: (e: CalendarEvent) => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={day !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{day ? fmt.day.format(day) : ""}</DialogTitle>
        </DialogHeader>
        {events.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("calendar.nothingOnDay")}</p>
        ) : (
          <EventList events={events} calOf={calOf} fmt={fmt} onSelect={onSelect} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function AddEventDialog({
  open,
  defaultDay,
  onClose,
}: {
  open: boolean;
  defaultDay: Date;
  onClose: (saved?: Date) => void;
}) {
  const { t } = useTranslation();
  const add = useAddPersonalEvent();

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const get = (key: string) => {
      const v = form.get(key);
      return typeof v === "string" ? v : "";
    };
    const date = get("date");
    add.mutate(
      { title: get("title"), date, time: get("time") || undefined },
      { onSuccess: () => onClose(parseLocal(date)) },
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
        add.reset();
      }}
    >
      <DialogContent>
        <form onSubmit={submit} className="contents">
          <DialogHeader>
            <DialogTitle>{t("calendar.newEvent.title")}</DialogTitle>
            <DialogDescription>{t("calendar.newEvent.description")}</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="event-title">{t("calendar.newEvent.name")}</FieldLabel>
              <Input id="event-title" name="title" required maxLength={200} autoComplete="off" />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field>
                <FieldLabel htmlFor="event-date">{t("calendar.newEvent.date")}</FieldLabel>
                <Input
                  id="event-date"
                  name="date"
                  type="date"
                  required
                  defaultValue={isoDate(defaultDay)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="event-time">{t("calendar.newEvent.time")}</FieldLabel>
                <Input id="event-time" name="time" type="time" />
              </Field>
            </div>
            {add.isError && <ErrorText>{t("calendar.newEvent.failed")}</ErrorText>}
          </FieldGroup>
          <DialogFooter>
            <DialogClose render={<Button variant="ghost" type="button" />}>
              {t("calendar.newEvent.cancel")}
            </DialogClose>
            <Button type="submit" disabled={add.isPending}>
              {add.isPending ? t("calendar.newEvent.saving") : t("calendar.newEvent.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Puts school dates in the calendar people already open (#36): a private feed link, or a file to import. */
function AddToCalendar() {
  const { t } = useTranslation();
  const file = useCalendarFile();
  const download = (scope: "me" | "public") =>
    file.mutate(
      { scope },
      {
        onSuccess: ({ filename, ics }) => {
          const url = URL.createObjectURL(new Blob([ics], { type: "text/calendar;charset=utf-8" }));
          Object.assign(document.createElement("a"), { href: url, download: filename }).click();
          URL.revokeObjectURL(url);
        },
      },
    );
  return (
    <PageSection title={t("calendar.add.title")} description={t("calendar.add.description")}>
      <div className="flex flex-col items-start gap-2">
        <FeedLink />
        <Button variant="outline" onClick={() => download("me")} disabled={file.isPending}>
          <DownloadIcon data-icon="inline-start" aria-hidden="true" />
          {t("calendar.add.mine")}
        </Button>
        <Button variant="ghost" onClick={() => download("public")} disabled={file.isPending}>
          <DownloadIcon data-icon="inline-start" aria-hidden="true" />
          {t("calendar.add.school")}
        </Button>
      </div>
      {file.isError && <ErrorText>{t("calendar.add.failed")}</ErrorText>}
      <p className="text-sm text-muted-foreground">{t("calendar.add.snapshot")}</p>
    </PageSection>
  );
}

/** The private iCal feed (#36): a secret link to copy or open in a calendar app, and a reset. */
function FeedLink() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [sectionId, setSectionId] = useState<SectionId>();
  const sections = useCalendarSections();
  const feed = useCalendarFeedLink(open, sectionId);
  const reset = useResetCalendarFeed();
  const off = !!feed.error && "code" in feed.error && feed.error.code === "FORBIDDEN";
  const options = [
    { value: "", label: t("calendar.feed.mine") },
    ...(sections.data ?? []).map((s) => ({ value: s.id as string, label: s.courseName })),
  ];
  const [confirming, setConfirming] = useState(false);
  const [copied, setCopied] = useState(false);

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setConfirming(false);
        setCopied(false);
      }}
    >
      <Button onClick={() => setOpen(true)}>
        <RssIcon data-icon="inline-start" aria-hidden="true" />
        {t("calendar.feed.button")}
      </Button>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("calendar.feed.title")}</DialogTitle>
          <DialogDescription>{t("calendar.feed.description")}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          {options.length > 1 && (
            <Field>
              <FieldLabel htmlFor="feed-which">{t("calendar.feed.which")}</FieldLabel>
              <Select
                items={options}
                value={sectionId ?? ""}
                onValueChange={(v) => {
                  setSectionId(sections.data?.find((s) => s.id === v)?.id);
                  setConfirming(false);
                  setCopied(false);
                }}
              >
                <SelectTrigger id="feed-which" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {options.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      <bdi>{o.label}</bdi>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}
          {feed.isPending ? (
            <Skeleton className="h-9" />
          ) : feed.isError ? (
            <p role="alert" className="text-sm">
              {off ? t("calendar.feed.off") : t("calendar.feed.loadFailed")}
            </p>
          ) : (
            <div className="flex gap-2">
              <Input
                readOnly
                dir="ltr"
                aria-label={t("calendar.feed.label")}
                value={feed.data.url}
                onFocus={(e) => e.currentTarget.select()}
              />
              <Button variant="outline" onClick={() => void copy(feed.data.url)}>
                <CopyIcon data-icon="inline-start" aria-hidden="true" />
                {copied ? t("calendar.feed.copied") : t("calendar.feed.copy")}
              </Button>
            </div>
          )}
          {feed.data && (
            <a
              className={buttonVariants({ variant: "outline" })}
              href={feed.data.url.replace(/^https?:/, "webcal:")}
            >
              <CalendarPlusIcon data-icon="inline-start" aria-hidden="true" />
              {t("calendar.feed.subscribe")}
            </a>
          )}
          <output className="sr-only">{copied ? t("calendar.feed.copiedStatus") : ""}</output>
          <p className="text-sm">
            <strong>{t("calendar.feed.private")}</strong> {t("calendar.feed.privateDetail")}
          </p>
          <p className="text-xs text-muted-foreground">{t("calendar.feed.preview")}</p>
        </div>
        <DialogFooter>
          {confirming ? (
            <>
              <p className="text-sm sm:me-auto">{t("calendar.feed.resetWarning")}</p>
              <Button variant="ghost" onClick={() => setConfirming(false)}>
                {t("calendar.feed.cancel")}
              </Button>
              <Button
                variant="danger"
                disabled={reset.isPending}
                onClick={() =>
                  reset.mutate(sectionId ? { sectionId } : {}, {
                    onSuccess: () => {
                      setConfirming(false);
                      setCopied(false);
                    },
                  })
                }
              >
                {t("calendar.feed.reset")}
              </Button>
            </>
          ) : (
            <Button variant="destructive" disabled={!feed.data} onClick={() => setConfirming(true)}>
              {t("calendar.feed.reset")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const FEED_ROLES: Role[] = ["parent", "student", "teacher"];

/** The principal's feed switches (#36): private feeds on or off, off by role, and the public feed. */
function FeedSwitches() {
  const { t } = useTranslation();
  const current = useFeedSettings(true);
  return (
    <PageSection
      title={t("calendar.feedSettings.title")}
      description={t("calendar.feedSettings.description")}
    >
      {current.isPending ? (
        <Skeleton className="h-24" />
      ) : current.isError ? (
        <ErrorText>{t("calendar.feedSettings.loadFailed")}</ErrorText>
      ) : (
        <FeedSwitchesForm saved={current.data} />
      )}
    </PageSection>
  );
}

function FeedSwitchesForm({ saved }: { saved: FeedSettings }) {
  const { t } = useTranslation();
  const save = useSetFeedSettings();
  const [draft, setDraft] = useState(saved);
  const [done, setDone] = useState(false);
  const changed = JSON.stringify(draft) !== JSON.stringify(saved);
  const set = (next: Partial<FeedSettings>) => {
    setDone(false);
    setDraft((d) => ({ ...d, ...next }));
  };
  return (
    <div className="flex flex-col gap-3 text-sm">
      <SwitchRow
        checked={draft.enabled}
        onChange={(on) => set({ enabled: on })}
        label={t("calendar.feedSettings.enabled")}
        help={t("calendar.feedSettings.enabledHelp")}
      />
      <fieldset className="flex flex-col gap-2 ps-6" disabled={!draft.enabled}>
        <legend className="mb-1 text-muted-foreground">{t("calendar.feedSettings.offFor")}</legend>
        {FEED_ROLES.map((role) => (
          <label key={role} className="flex items-center gap-2">
            <Checkbox
              checked={draft.offForRoles.includes(role)}
              disabled={!draft.enabled}
              onCheckedChange={(on) =>
                set({
                  offForRoles: on
                    ? [...draft.offForRoles, role]
                    : draft.offForRoles.filter((r) => r !== role),
                })
              }
            />
            {t(`roles.${role}`)}
          </label>
        ))}
      </fieldset>
      <SwitchRow
        checked={draft.publicFeed}
        onChange={(on) => set({ publicFeed: on })}
        label={t("calendar.feedSettings.publicFeed")}
        help={t("calendar.feedSettings.publicFeedHelp")}
      />
      {changed && (
        <div>
          <Button
            disabled={save.isPending}
            onClick={() => save.mutate(draft, { onSuccess: () => setDone(true) })}
          >
            {t("calendar.feedSettings.save")}
          </Button>
        </div>
      )}
      <div aria-live="polite" className="empty:hidden">
        {done && !changed && <p>{t("calendar.feedSettings.saved")}</p>}
        {save.isError && <ErrorText>{t("calendar.feedSettings.saveFailed")}</ErrorText>}
      </div>
    </div>
  );
}

function SwitchRow(props: {
  checked: boolean;
  onChange: (on: boolean) => void;
  label: string;
  help: string;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id={id}
        aria-describedby={`${id}-help`}
        checked={props.checked}
        onCheckedChange={props.onChange}
      />
      <div>
        <label htmlFor={id} className="font-medium">
          {props.label}
        </label>
        <p id={`${id}-help`} className="text-muted-foreground">
          {props.help}
        </p>
      </div>
    </div>
  );
}
