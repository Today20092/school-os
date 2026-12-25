import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  CONFERENCE_EVENT,
  errorKind,
  groupOfEvent,
  hasRole,
  holds,
  isSchoolEvent,
} from "@school-os/contract";
import { ChevronLeftIcon, ChevronRightIcon, PlusIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import * as z from "zod";
import type { CalendarEvent, ClassColor, Person, SectionId } from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import { Checkbox } from "@school-os/ui/components/checkbox";
import { ErrorText } from "@school-os/ui/components/error-text";
import { gradeName } from "@school-os/ui/lib/format";
import { Page, PageHeader } from "@school-os/ui/components/page";
import { Skeleton } from "@school-os/ui/components/skeleton";
import { toast } from "@school-os/ui/components/toast";
import { ToggleGroup, ToggleGroupItem } from "@school-os/ui/components/toggle-group";
import { ChildSwitcher } from "@school-os/module-home";
import { tint } from "@school-os/ui/lib/tint";
import { useScreenCommand } from "@school-os/ui/lib/shortcuts";
import { cn } from "@school-os/ui/lib/utils";
import {
  byListedDay,
  calendarKeys,
  endDay,
  eventsOn,
  forChild,
  startDay,
  OTHER_TEACHERS_CAL_KEY,
  storedOtherTeacherSections,
  storedOtherTeachers,
  storedView,
  storeOtherTeacherSections,
  type Cal,
} from "../calendar-model.ts";
import { AddToCalendar } from "../components/add-to-calendar.tsx";
import {
  ComingUp,
  Earlier,
  EventList,
  MonthView,
  type ListProps,
} from "../components/calendar-views.tsx";
import { OtherTeachersDialog } from "../components/event-dialogs.tsx";
import { AddEventDialog } from "../components/event-form.tsx";
import { EventPopup, type Deleted } from "../components/event-popup.tsx";
import { FeedSwitches } from "../components/feed-switches.tsx";
import { addDays, addMonths, isoDate, monthRange, parseLocal, sameDay } from "../dates.ts";
import type { View } from "../dates.ts";
import { useFormats } from "../formats.ts";
import {
  useCalendarEvents,
  useCalendarOtherSections,
  useCalendarSections,
  useDeleteEvent,
  useMe,
  useMoreCalendarEvents,
  useRestoreEvent,
  useSchoolSections,
  useSetCalendarView,
} from "../hooks.ts";
import { newEventCommand } from "../manifest.ts";

const TINTS: ClassColor[] = ["blue", "teal", "green", "amber", "rose", "violet"];

/** "Coming up" loads this many days at a time, the most the server answers at once. */
const AHEAD = 100;
const EARLIER = 30;

/** What the history entry of an open event remembers, so Back and a reload keep the person's place. */
const Place = z.object({
  calendar: z.object({
    day: z.iso.date(),
    hidden: z.array(z.string()),
    view: z.enum(["list", "month"]).optional(),
    child: z.string().optional(),
  }),
});

/** `eventId` and `date` open one event, for links from other screens. */
export function CalendarPage({
  eventId,
  date,
}: { eventId?: string | undefined; date?: string | undefined } = {}) {
  const { t, i18n } = useTranslation();
  const fmt = useFormats();
  const me = useMe();
  const staff = hasRole(me.person, "teacher") || hasRole(me.person, "admin");
  const teacher = hasRole(me.person, "teacher");
  const [otherTeachersChoice, setOtherTeachersChoice] = useState<{
    personId: string;
    sectionIds: SectionId[];
  } | null>(null);
  const storedSectionIds =
    otherTeachersChoice?.personId === me.person.id
      ? otherTeachersChoice.sectionIds
      : storedOtherTeacherSections(me.person.id);
  const today = parseLocal(me.today);
  const navigate = useNavigate();
  const router = useRouter();
  const [place] = useState(() => Place.safeParse(router.history.location.state).data?.calendar);
  const [cursor, setCursor] = useState(() => {
    const day = place?.day ?? date;
    return day ? parseLocal(day) : today;
  });
  // A link to a day opens its month with the day listed, without changing the saved view.
  const [chosen, setChosen] = useState<View | undefined>(
    place?.view ?? (date && !eventId ? "month" : undefined),
  );
  // The account's choice comes with `me`, so no other view shows first.
  const view = chosen ?? me.calendarView ?? storedView() ?? (staff ? "month" : "list");
  const saveView = useSetCalendarView();
  const [child, setChild] = useState(place?.child);
  const [more, setMore] = useState(0);
  const [earlier, setEarlier] = useState(false);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set(place?.hidden));
  const opener = useRef<HTMLElement>(null);
  const [deleted, setDeleted] = useState<Deleted & { closedPopup: boolean }>();
  const restore = useRestoreEvent();
  const remove = useDeleteEvent();
  const [notDeleted, setNotDeleted] = useState<Deleted>();
  /** The event open now, for an answer that comes after another was opened or this one closed. */
  const openId = useRef(eventId);
  useEffect(() => {
    openId.current = eventId;
    // Left Calendar: a late answer must not bring the person back.
    return () => {
      openId.current = undefined;
    };
  }, [eventId]);
  const heading = useRef<HTMLHeadingElement>(null);
  const [openOtherTeacherEvents, setOpenOtherTeacherEvents] = useState<CalendarEvent[] | null>(
    null,
  );
  /** The pop-up for a new event, with the day it was opened for, if it was opened for one. */
  const [adding, setAdding] = useState<{ day?: Date } | null>(null);
  const manages = holds(me.person, "manageCalendar");

  const ahead = (n: number) => ({
    from: isoDate(addDays(today, AHEAD * n)),
    to: isoDate(addDays(today, AHEAD * (n + 1) - 1)),
  });
  const month = monthRange(cursor);
  const range =
    view === "month"
      ? { from: isoDate(month.start), to: isoDate(addDays(month.end, -1)) }
      : ahead(0);
  const earlierFrom = isoDate(addDays(today, -EARLIER));
  const moreRanges =
    view === "month"
      ? []
      : [
          ...Array.from({ length: more }, (_, i) => ahead(i + 1)),
          ...(earlier ? [{ from: earlierFrom, to: isoDate(addDays(today, -1)) }] : []),
        ];
  const listEnd = ahead(more).to;
  const sections = useCalendarSections();
  const otherSections = useCalendarOtherSections(teacher);
  // Undefined until loaded: no other class is picked until the list arrives.
  const otherList = otherSections.data;
  const selectedOtherSectionIds =
    otherList === undefined
      ? []
      : (
          storedSectionIds ??
          (storedOtherTeachers(me.person.id) ? otherList.map((section) => section.id) : [])
        ).filter((sectionId) => otherList.some((section) => section.id === sectionId));
  const includeOtherSections = teacher && selectedOtherSectionIds.length > 0;
  // shortcut: a partial pick of over 500 classes hits the contract cap; raise it for a school that big.
  const pickedOthers =
    selectedOtherSectionIds.length === otherList?.length ? undefined : selectedOtherSectionIds;
  const events = useCalendarEvents(range.from, range.to, includeOtherSections, pickedOthers);
  const extra = useMoreCalendarEvents(moreRanges, includeOtherSections, pickedOthers);
  const allSections = useSchoolSections(manages);

  const given = (p: Person) => (i18n.language === "ar" && p.arabicGivenName) || p.givenName;
  const tinted = (i: number) => tint[TINTS[i % TINTS.length] ?? "blue"];
  // A parent filters by child; everyone else by class.
  const byChild = hasRole(me.person, "parent");
  // A child who left has no days coming (issue 947).
  const kids = byChild ? me.students.filter((s) => !s.left) : [];
  const picked = kids.length > 1 ? kids.find((s) => s.id === child)?.id : undefined;
  const schoolCal: Cal = {
    key: "school",
    label: t("calendar.calendars.school"),
    bg: "bg-muted-foreground",
    border: "border-muted-foreground",
  };
  const cals: Cal[] = [
    ...(byChild
      ? kids.map((s) => ({ key: `student:${s.id}`, label: given(s) }))
      : (sections.data ?? []).map((s) => ({ key: `section:${s.id}`, label: s.courseName }))
    ).map((c, i) => ({ ...c, bg: tinted(i).bg, border: tinted(i).border })),
    schoolCal,
    ...(teacher
      ? [
          {
            key: OTHER_TEACHERS_CAL_KEY,
            label: t("calendar.calendars.otherTeachers"),
            bg: "bg-muted-foreground",
            border: "border-muted-foreground",
          },
        ]
      : []),
    {
      key: "personal",
      label: t("calendar.calendars.personal"),
      // Gray like the school's events, so its shape tells them apart: a hollow dot, a dashed edge.
      bg: "border-2 border-muted-foreground bg-transparent",
      border: "border-dashed border-muted-foreground",
    },
  ];
  const calByKey = new Map(cals.map((c) => [c.key, c]));
  const scope = {
    byChild,
    sections: sections.data ?? [],
    students: me.students,
    otherSectionIds: selectedOtherSectionIds,
  };

  const calOf = (e: CalendarEvent) =>
    calByKey.get(calendarKeys(e, scope)[0] ?? "school") ?? schoolCal;
  // After the teacher opts out, other classes' events still held from the last load stay hidden.
  // Whoever manages shared events sees every class's, so they can change them (issue 360).
  const ownSection = (e: CalendarEvent, a = e.audience) =>
    a.scope !== "section" ||
    (manages && isSchoolEvent(e)) ||
    selectedOtherSectionIds.includes(a.sectionId) ||
    (sections.data?.some((s) => s.id === a.sectionId) ?? false);
  // The same event can come from two ranges; a child's own due date has its own start.
  const loaded = new Map(
    [...(events.data ?? []), ...extra.events].map((e) => [`${e.id}|${e.startsAt}`, e]),
  );
  const visible = [...loaded.values()].filter(
    (e) =>
      ownSection(e) &&
      calendarKeys(e, scope).some((k) => !hidden.has(k)) &&
      forChild(calendarKeys(e, scope), picked),
  );
  const onDay = (d: Date) => eventsOn(visible, isoDate(d));
  const comingUp = byListedDay(
    visible.filter((e) => endDay(e) >= me.today && startDay(e) <= listEnd),
    me.today,
  );
  const past = byListedDay(
    visible.filter((e) => endDay(e) < me.today && endDay(e) >= earlierFrom),
    earlierFrom,
  );

  const className = (id: SectionId) =>
    (
      sections.data?.find((s) => s.id === id) ??
      otherList?.find((s) => s.id === id) ??
      allSections.data?.find((s) => s.id === id)
    )?.courseName;
  /** A row's words after its time: what it is, for which class or whom, and which child. */
  const about = (e: CalendarEvent) => {
    const a = e.audience;
    const kind = t(`calendar.kind.${e.kind}`);
    const who = e.ownerId
      ? t("calendar.popup.onlyYou")
      : groupOfEvent(e.id) !== undefined || e.id.startsWith(CONFERENCE_EVENT)
        ? e.place
        : e.kind === "project"
          ? t("calendar.popup.staffOnly")
          : a.scope === "section"
            ? (className(a.sectionId) ?? t("calendar.detail.class"))
            : a.scope === "grade"
              ? gradeName(a.gradeLevel)
              : (e.place ?? t("calendar.form.school"));
    const names = calendarKeys(e, scope).flatMap((k) =>
      kids.filter((s) => k === `student:${s.id}`).map(given),
    );
    return [
      ...(e.ownerId ? [] : [kind]),
      ...(who ? [who] : []),
      ...(names.length ? [names.join(t("calendar.comma"))] : []),
    ];
  };

  const setOtherSections = (sectionIds: readonly SectionId[]) => {
    const next = [...new Set(sectionIds)];
    storeOtherTeacherSections(me.person.id, next);
    setOtherTeachersChoice({ personId: me.person.id, sectionIds: next });
  };
  const toggle = (key: string, on: boolean) => {
    setHidden((h) => {
      const next = new Set(h);
      if (on) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // The open event is the address's, so it can be sent, reloaded and left with Back (issue 819).
  const open = (e: CalendarEvent, from?: HTMLElement) => {
    const pressed = document.activeElement;
    opener.current = from ?? (pressed instanceof HTMLElement ? pressed : null);
    setDeleted(undefined);
    void navigate({
      to: "/calendar",
      search: { event: e.id, date: startDay(e) },
      state: (state) => {
        const kept = {
          ...state,
          calendar: { day: isoDate(cursor), hidden: [...hidden], view: chosen, child },
        };
        return kept;
      },
      resetScroll: false,
    });
  };
  const close = () => {
    // Opened from here: go back to the entry before. A direct link has none of ours to go back to.
    if (Place.safeParse(router.history.location.state).success) router.history.back();
    else void navigate({ to: "/calendar", search: {}, replace: true, resetScroll: false });
  };
  // Not `mutate`'s callbacks: a second delete would drop the first one's.
  const deleteEvent = (gone: Deleted) => {
    setNotDeleted(undefined);
    remove.mutateAsync({ id: gone.id }).then(
      () => {
        const closedPopup = openId.current === gone.id;
        setDeleted({ ...gone, closedPopup });
        if (!closedPopup) return;
        // The pressed event is gone, so focus goes to the Undo line instead.
        opener.current = null;
        close();
      },
      () => setNotDeleted(gone),
    );
  };
  /** The button that opened the other teachers' list, which is gone by the time an event opens. */
  const dayButton = useRef<HTMLElement>(null);
  const rememberDay = () => {
    const pressed = document.activeElement;
    dayButton.current = pressed instanceof HTMLElement ? pressed : null;
  };

  const list: ListProps = {
    calOf,
    about,
    fmt,
    onSelect: open,
    onOpenOtherTeachers: (others) => {
      rememberDay();
      setOpenOtherTeacherEvents(others);
    },
  };
  /** After a save: that day, which "Coming up" shows only from today to where it has loaded. */
  const showDay = (day: Date) => {
    setCursor(day);
    const iso = isoDate(day);
    if (view === "list" && (iso < me.today || iso > listEnd)) setChosen("month");
  };

  /** What the pop-up gives focus back to when what opened it is gone by then. */
  const addOpener = useRef<HTMLElement | null>(null);
  const add = (day?: Date, from?: HTMLElement | null) => {
    const pressed = document.activeElement;
    addOpener.current = from ?? (pressed instanceof HTMLElement ? pressed : null);
    setDeleted(undefined);
    setAdding(day ? { day } : {});
  };
  useScreenCommand(newEventCommand, () => add());

  return (
    <Page>
      <PageHeader
        title={t("calendar.title")}
        actions={
          <Button onClick={() => add()}>
            <PlusIcon data-icon="inline-start" aria-hidden="true" />
            {t("calendar.newEvent.button")}
          </Button>
        }
      />
      {deleted && (
        <Undo
          key={deleted.id}
          takeFocus={deleted.closedPopup}
          text={t(deleted.shared ? "calendar.popup.deletedAll" : "calendar.popup.deleted", {
            title: deleted.title,
          })}
          busy={restore.isPending}
          onUndo={() =>
            restore.mutate(
              { id: deleted.id },
              {
                onSuccess: () => {
                  setDeleted(undefined);
                  toast.add({
                    title: t("calendar.popup.restored", { title: deleted.title }),
                    type: "success",
                  });
                },
              },
            )
          }
        />
      )}
      {restore.isError && <ErrorText>{t(`errors.${errorKind(restore.error)}`)}</ErrorText>}
      {notDeleted && notDeleted.id !== eventId && (
        <ErrorText>{t("calendar.popup.deleteFailed", { title: notDeleted.title })}</ErrorText>
      )}
      <ChildSwitcher
        students={kids}
        value={picked ?? "all"}
        all={t("calendar.allChildren")}
        onChange={(id) => setChild(id === "all" ? undefined : id)}
      />
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <section aria-labelledby="calendar-range" className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2
              ref={heading}
              tabIndex={-1}
              id="calendar-range"
              aria-live="polite"
              className="me-auto font-heading text-xl font-bold"
            >
              {view === "month" ? fmt.month.format(cursor) : t("calendar.list.title")}
            </h2>
            {view === "month" && (
              <div className="flex items-center">
                {!sameDay(cursor, today) && (
                  <Button variant="outline" onClick={() => setCursor(today)}>
                    {t("calendar.today")}
                  </Button>
                )}
                {([-1, 1] as const).map((n) => (
                  <Button
                    key={n}
                    variant="ghost"
                    size="icon"
                    aria-label={t(n < 0 ? "calendar.previousMonth" : "calendar.nextMonth")}
                    onClick={() => {
                      const next = addMonths(
                        new Date(cursor.getFullYear(), cursor.getMonth(), 1),
                        n,
                      );
                      // This month opens on today, any other on its first day.
                      setCursor(
                        next.getMonth() === today.getMonth() &&
                          next.getFullYear() === today.getFullYear()
                          ? today
                          : next,
                      );
                    }}
                  >
                    {n < 0 ? (
                      <ChevronLeftIcon aria-hidden="true" className="rtl:rotate-180" />
                    ) : (
                      <ChevronRightIcon aria-hidden="true" className="rtl:rotate-180" />
                    )}
                  </Button>
                ))}
              </div>
            )}
            <ToggleGroup
              aria-label={t("calendar.view.label")}
              variant="outline"
              value={[view]}
              onValueChange={(v: unknown[]) => {
                const next = v[0];
                if (next === "month" || next === "list") {
                  setChosen(next);
                  saveView.mutate({ view: next });
                }
              }}
            >
              <ToggleGroupItem value="list">{t("calendar.view.list")}</ToggleGroupItem>
              <ToggleGroupItem value="month">{t("calendar.view.month")}</ToggleGroupItem>
            </ToggleGroup>
          </div>

          {/* Class events are told apart by the reader's own classes, so both must load (issue 427). */}
          {events.isPending ||
          sections.isPending ||
          // The month just left is not what is coming.
          (view === "list" && events.isPlaceholderData) ? (
            <Skeleton aria-busy="true" aria-label={t("calendar.loading")} className="h-[32rem]" />
          ) : events.isError || sections.isError ? (
            <div role="alert" className="flex flex-col items-start gap-2">
              <p>{t("calendar.loadFailed")}</p>
              <Button
                variant="outline"
                onClick={() => {
                  void events.refetch();
                  void sections.refetch();
                }}
              >
                {t("calendar.popup.tryAgain")}
              </Button>
            </div>
          ) : view === "month" ? (
            <>
              <MonthView
                today={today}
                selected={cursor}
                onDay={onDay}
                calOf={calOf}
                fmt={fmt}
                onSelectDay={setCursor}
              />
              <section aria-labelledby="calendar-day" className="flex flex-col gap-2">
                <h3 id="calendar-day" aria-live="polite" className="font-heading font-bold">
                  {sameDay(cursor, today) ? `${t("calendar.todayPrefix")} · ` : ""}
                  {fmt.day.format(cursor)}
                </h3>
                {onDay(cursor).length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("calendar.nothingOnDay")}</p>
                ) : (
                  <EventList events={onDay(cursor)} {...list} />
                )}
                <Button variant="outline" className="self-start" onClick={() => add(cursor)}>
                  <PlusIcon data-icon="inline-start" aria-hidden="true" />
                  {t("calendar.form.addOnDay")}
                </Button>
              </section>
            </>
          ) : (
            <>
              <Button
                variant="ghost"
                className="-ms-2.5 self-start"
                aria-expanded={earlier}
                onClick={() => setEarlier((on) => !on)}
              >
                {t(earlier ? "calendar.list.hideEarlier" : "calendar.list.showEarlier")}
              </Button>
              {earlier && !extra.isPending && !extra.isError && (
                <Earlier byDay={past} today={today} {...list} />
              )}
              {comingUp.length === 0 && (
                <p>
                  {t(
                    picked || hidden.size > 0 ? "calendar.list.emptyChosen" : "calendar.list.empty",
                  )}
                </p>
              )}
              <ComingUp byDay={comingUp} today={today} {...list} />
              {extra.isError && (
                <div role="alert" className="flex flex-col items-start gap-2">
                  <p>{t("calendar.list.moreFailed")}</p>
                  <Button variant="outline" onClick={extra.retry}>
                    {t("calendar.popup.tryAgain")}
                  </Button>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
                <p>
                  {t("calendar.list.upTo", {
                    date: fmt.range.format(parseLocal(listEnd)),
                  })}
                </p>
                <Button
                  variant="outline"
                  disabled={extra.isPending}
                  focusableWhenDisabled
                  onClick={() => setMore((n) => n + 1)}
                >
                  {t(extra.isPending ? "calendar.loading" : "calendar.list.showLater")}
                </Button>
              </div>
            </>
          )}
        </section>

        <aside aria-label={t("calendar.calendars.title")} className="flex flex-col gap-8">
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 font-heading font-bold">{t("calendar.calendars.title")}</legend>
            {cals
              // Two or more children are picked above the calendar, not ticked here.
              .filter(
                ({ key }) =>
                  key !== OTHER_TEACHERS_CAL_KEY &&
                  !(kids.length > 1 && key.startsWith("student:")),
              )
              .map(({ key, label, bg }) => (
                <label key={key} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    aria-label={label}
                    checked={!hidden.has(key)}
                    onCheckedChange={(on) => toggle(key, on)}
                  />
                  <span aria-hidden="true" className={cn("size-3 shrink-0 rounded-full", bg)} />
                  <bdi>{label}</bdi>
                </label>
              ))}
          </fieldset>
          {teacher && (
            <fieldset className="flex flex-col gap-1">
              <legend className="mb-2 font-heading font-bold">
                {t("calendar.calendars.otherTeachers")}
              </legend>
              <p className="text-sm text-muted-foreground">
                {t("calendar.calendars.otherTeachersHelp")}
              </p>
              {otherList !== undefined && otherList.length > 0 && (
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <Checkbox
                    aria-label={t("calendar.calendars.otherTeachers")}
                    checked={selectedOtherSectionIds.length === otherList.length}
                    indeterminate={
                      selectedOtherSectionIds.length > 0 &&
                      selectedOtherSectionIds.length < otherList.length
                    }
                    onCheckedChange={(on) =>
                      setOtherSections(on ? otherList.map((section) => section.id) : [])
                    }
                  />
                  <bdi className="font-medium">{t("calendar.calendars.otherTeachers")}</bdi>
                </label>
              )}
              {otherSections.isPending && (
                <output aria-live="polite" className="text-sm text-muted-foreground">
                  {t("calendar.loading")}
                </output>
              )}
              {otherSections.isError && (
                <p role="alert" className="text-sm text-destructive">
                  {t("calendar.calendars.otherSectionsLoadFailed")}
                </p>
              )}
              {otherList?.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  {t("calendar.calendars.noOtherTeacherSections")}
                </p>
              )}
              {[...new Set(otherList?.map((section) => section.gradeLevel))]
                .sort((a, b) => a - b)
                .map((grade) => {
                  const gradeSections = (otherList ?? []).filter(
                    (section) => section.gradeLevel === grade,
                  );
                  const selectedInGrade = gradeSections.filter((section) =>
                    selectedOtherSectionIds.includes(section.id),
                  );
                  const allSelected = selectedInGrade.length === gradeSections.length;
                  const indeterminate =
                    selectedInGrade.length > 0 && selectedInGrade.length < gradeSections.length;
                  return (
                    <div key={grade} className="flex flex-col gap-1">
                      <label className="flex min-h-11 items-center gap-2 text-sm">
                        <Checkbox
                          aria-label={gradeName(grade)}
                          checked={allSelected}
                          indeterminate={indeterminate}
                          onCheckedChange={(on) =>
                            setOtherSections(
                              on
                                ? [
                                    ...selectedOtherSectionIds,
                                    ...gradeSections.map((section) => section.id),
                                  ]
                                : selectedOtherSectionIds.filter(
                                    (sectionId) =>
                                      !gradeSections.some((section) => section.id === sectionId),
                                  ),
                            )
                          }
                        />
                        <bdi>{gradeName(grade)}</bdi>
                      </label>
                      {selectedInGrade.length > 0 &&
                        gradeSections.map((section) => (
                          <label
                            key={section.id}
                            className="flex min-h-11 items-center gap-2 ps-5 text-sm"
                          >
                            <Checkbox
                              aria-label={section.courseName}
                              checked={selectedOtherSectionIds.includes(section.id)}
                              onCheckedChange={(on) =>
                                setOtherSections(
                                  on
                                    ? [...selectedOtherSectionIds, section.id]
                                    : selectedOtherSectionIds.filter(
                                        (sectionId) => sectionId !== section.id,
                                      ),
                                )
                              }
                            />
                            <bdi>{section.courseName}</bdi>
                          </label>
                        ))}
                    </div>
                  );
                })}
            </fieldset>
          )}
          <AddToCalendar />
          {holds(me.person, "manageCalendarFeeds") && <FeedSwitches />}
        </aside>
      </div>

      <EventPopup
        at={eventId ? { id: eventId, date } : undefined}
        fmt={fmt}
        staff={staff}
        // After a reload nothing was pressed here: the range's name, rather than the page's body.
        finalFocus={() => (opener.current?.isConnected ? opener.current : heading.current)}
        onClose={close}
        onSaved={showDay}
        onDelete={deleteEvent}
        deleting={remove.isPending ? remove.variables.id : undefined}
        failed={notDeleted?.id}
      />
      <OtherTeachersDialog
        events={openOtherTeacherEvents}
        calOf={calOf}
        about={about}
        fmt={fmt}
        onClose={() => setOpenOtherTeacherEvents(null)}
        onSelect={(e) => {
          setOpenOtherTeacherEvents(null);
          open(e, dayButton.current ?? undefined);
        }}
      />
      <AddEventDialog
        open={adding !== null}
        day={adding?.day}
        defaultDay={view === "month" ? cursor : today}
        shared={manages}
        teacher={teacher}
        finalFocus={() => (addOpener.current?.isConnected ? addOpener.current : heading.current)}
        onClose={(saved) => {
          setAdding(null);
          if (saved) showDay(saved);
        }}
      />
    </Page>
  );
}

/** What was just deleted, with its Undo, which gets focus if what was focused is gone. */
function Undo({
  text,
  onUndo,
  busy,
  takeFocus,
}: {
  text: string;
  onUndo: () => void;
  busy: boolean;
  takeFocus: boolean;
}) {
  const { t } = useTranslation();
  const button = useRef<HTMLButtonElement>(null);
  // After the closing pop-up has given focus back.
  useEffect(() => {
    const later = setTimeout(() => {
      // A late answer doesn't pull focus from another pop-up or a field.
      if (takeFocus || document.activeElement === document.body) button.current?.focus();
    }, 150);
    return () => clearTimeout(later);
  }, [takeFocus]);
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3">
      <output className="min-w-0 break-words">
        <bdi>{text}</bdi>
      </output>
      <Button ref={button} variant="outline" size="sm" disabled={busy} onClick={onUndo}>
        {t("calendar.popup.undo")}
      </Button>
    </div>
  );
}
