import { useNavigate, useRouter } from "@tanstack/react-router";
import { errorKind, hasRole, holds, isSchoolEvent } from "@school-os/contract";
import { ChevronLeftIcon, ChevronRightIcon, PlusIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { arSA, enUS } from "react-day-picker/locale";
import * as z from "zod";
import type { CalendarEvent, ClassColor, Person, SectionId } from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import { Calendar } from "@school-os/ui/components/calendar";
import { Checkbox } from "@school-os/ui/components/checkbox";
import { ErrorText } from "@school-os/ui/components/error-text";
import { gradeName } from "@school-os/ui/lib/format";
import { Page, PageHeader } from "@school-os/ui/components/page";
import { Skeleton } from "@school-os/ui/components/skeleton";
import { toast } from "@school-os/ui/components/toast";
import { ToggleGroup, ToggleGroupItem } from "@school-os/ui/components/toggle-group";
import { tint } from "@school-os/ui/lib/tint";
import { useScreenCommand } from "@school-os/ui/lib/shortcuts";
import { cn } from "@school-os/ui/lib/utils";
import {
  calendarKeys,
  eventsOn,
  startDay,
  OTHER_TEACHERS_CAL_KEY,
  storedOtherTeacherSections,
  storedOtherTeachers,
  storedView,
  storeOtherTeacherSections,
  storeView,
  type Cal,
} from "../calendar-model.ts";
import { AddToCalendar } from "../components/add-to-calendar.tsx";
import { AgendaView, MonthView, WeekView } from "../components/calendar-views.tsx";
import { DayDialog, OtherTeachersDialog } from "../components/event-dialogs.tsx";
import { AddEventDialog } from "../components/event-form.tsx";
import { EventPopup, type Deleted } from "../components/event-popup.tsx";
import { FeedSwitches } from "../components/feed-switches.tsx";
import { addDays, isoDate, parseLocal, step, viewRange } from "../dates.ts";
import type { View } from "../dates.ts";
import { useFormats } from "../formats.ts";
import {
  useCalendarEvents,
  useCalendarOtherSections,
  useCalendarSections,
  useDeleteEvent,
  useMe,
  useRestoreEvent,
} from "../hooks.ts";
import { newEventCommand } from "../manifest.ts";

const TINTS: ClassColor[] = ["blue", "teal", "green", "amber", "rose", "violet"];

/** What the history entry of an open event remembers, so Back and a reload keep the person's place. */
const Place = z.object({
  calendar: z.object({ day: z.iso.date(), hidden: z.array(z.string()) }),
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
  const [view, setView] = useState<View>(() => storedView() ?? (staff ? "month" : "agenda"));
  const today = parseLocal(me.today);
  const navigate = useNavigate();
  const router = useRouter();
  const [place] = useState(() => Place.safeParse(router.history.location.state).data?.calendar);
  const [cursor, setCursor] = useState(() => {
    const day = place?.day ?? date;
    return day ? parseLocal(day) : today;
  });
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
  const [openDay, setOpenDay] = useState<Date | null>(null);
  const [openOtherTeacherEvents, setOpenOtherTeacherEvents] = useState<CalendarEvent[] | null>(
    null,
  );
  /** The pop-up for a new event, with the day it was opened for, if it was opened for one. */
  const [adding, setAdding] = useState<{ day?: Date } | null>(null);
  const manages = holds(me.person, "manageCalendar");

  const { start, end } = viewRange(view, cursor);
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
  const events = useCalendarEvents(
    isoDate(start),
    isoDate(addDays(end, -1)),
    includeOtherSections,
    // shortcut: a partial pick of over 500 classes hits the contract cap; raise it for a school that big.
    selectedOtherSectionIds.length === otherList?.length ? undefined : selectedOtherSectionIds,
  );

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
      ? // A child who left has no days coming (issue 947).
        me.students.filter((s) => !s.left).map((s) => ({ key: `student:${s.id}`, label: given(s) }))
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
  const visible = (events.data ?? []).filter(
    (e) => ownSection(e) && calendarKeys(e, scope).some((k) => !hidden.has(k)),
  );
  const onDay = (d: Date) => eventsOn(visible, isoDate(d));

  const title =
    view === "month" ? fmt.month.format(cursor) : fmt.range.formatRange(start, addDays(end, -1));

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
        const kept = { ...state, calendar: { day: isoDate(cursor), hidden: [...hidden] } };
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
  /** The day button that opened the day's list, which is gone by the time an event opens. */
  const dayButton = useRef<HTMLElement>(null);
  const rememberDay = () => {
    const pressed = document.activeElement;
    dayButton.current = pressed instanceof HTMLElement ? pressed : null;
  };

  const viewProps = {
    today,
    start,
    end,
    onDay,
    calOf,
    fmt,
    onSelect: open,
    onOpenOtherTeachers: (others: CalendarEvent[]) => {
      rememberDay();
      setOpenOtherTeacherEvents(others);
    },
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
              ref={heading}
              tabIndex={-1}
              id="calendar-range"
              aria-live="polite"
              className="me-auto font-heading text-lg font-bold"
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

          {/* Class events are told apart by the reader's own classes, so both must load (issue 427). */}
          {events.isPending || sections.isPending ? (
            <Skeleton aria-busy="true" aria-label={t("calendar.loading")} className="h-[32rem]" />
          ) : events.isError || sections.isError ? (
            <p role="alert">{t("calendar.loadFailed")}</p>
          ) : view === "month" ? (
            <MonthView
              {...viewProps}
              cursor={cursor}
              onOpenDay={(day) => {
                rememberDay();
                // A grey day of the month before or after opens its list; the month shown stays.
                if (day.getMonth() === cursor.getMonth()) setCursor(day);
                setOpenDay(day);
              }}
            />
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
            today={today}
            selected={cursor}
            onSelect={(d: Date | undefined) => d && setCursor(d)}
            month={cursor}
            onMonthChange={(m: Date) => setCursor(m)}
            required
          />
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 font-heading font-bold">{t("calendar.calendars.title")}</legend>
            {cals
              .filter(({ key }) => key !== OTHER_TEACHERS_CAL_KEY)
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
        onSaved={setCursor}
        onDelete={deleteEvent}
        deleting={remove.isPending ? remove.variables.id : undefined}
        failed={notDeleted?.id}
      />
      <DayDialog
        day={openDay}
        events={openDay ? onDay(openDay) : []}
        calOf={calOf}
        fmt={fmt}
        onClose={() => setOpenDay(null)}
        onSelect={(e) => {
          setOpenDay(null);
          open(e, dayButton.current ?? undefined);
        }}
        onOpenOtherTeachers={(others) => {
          setOpenDay(null);
          setOpenOtherTeacherEvents(others);
        }}
        onAdd={(day) => {
          setOpenDay(null);
          add(day, dayButton.current);
        }}
      />
      <OtherTeachersDialog
        events={openOtherTeacherEvents}
        calOf={calOf}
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
        defaultDay={cursor}
        shared={manages}
        teacher={teacher}
        finalFocus={() => (addOpener.current?.isConnected ? addOpener.current : heading.current)}
        onClose={(saved) => {
          setAdding(null);
          if (saved) setCursor(saved);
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
