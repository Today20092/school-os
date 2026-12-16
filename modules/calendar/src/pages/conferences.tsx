import { Link } from "@tanstack/react-router";
import {
  ConferenceClash,
  type ConferenceSlot,
  errorKind,
  hasRole,
  type Person,
} from "@school-os/contract";
import { useEffect, useId, useMemo, useRef } from "react";
import type { FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@school-os/ui/components/empty";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Field, FieldGroup, FieldLabel } from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import { Page, PageHeader, PageSection } from "@school-os/ui/components/page";
import { Skeleton } from "@school-os/ui/components/skeleton";
import { firstName } from "@school-os/ui/lib/format";
import { parseLocal } from "../dates.ts";
import { useConferenceChange, useConferenceSlots, useMe } from "../hooks.ts";

/** Dates and times in the active language, with Western digits like the calendar. */
function useFormat() {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  return useMemo(() => {
    const locale = lang === "ar" ? "ar-u-nu-latn" : "en-US";
    const day = new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric" });
    const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" });
    return {
      day: (s: ConferenceSlot) => day.format(parseLocal(s.startsAt)),
      time: (s: ConferenceSlot) => time.format(parseLocal(s.startsAt)),
    };
  }, [lang]);
}

/** Slots grouped by a key, keeping their order. */
function groupBy(slots: ConferenceSlot[], key: (s: ConferenceSlot) => string) {
  const groups = new Map<string, ConferenceSlot[]>();
  for (const s of slots) groups.set(key(s), [...(groups.get(key(s)) ?? []), s]);
  return groups;
}
const byDay = (slots: ConferenceSlot[]) => groupBy(slots, (s) => s.startsAt.slice(0, 10));

/**
 * Parent–teacher conferences (issue 205, Canvas Scheduler): a teacher offers times, a parent books one
 * for each child and teacher. A booking also shows on both people's calendars.
 */
export function ConferencesPage() {
  const { t } = useTranslation();
  const me = useMe();
  const slots = useConferenceSlots();
  const teacher = hasRole(me.person, "teacher");
  const parent = hasRole(me.person, "parent");

  return (
    <Page width="narrow">
      <PageHeader
        title={t("conferences.title")}
        description={
          <>
            {t("conferences.description")}{" "}
            <Link to="/calendar" className="underline underline-offset-4">
              {t("conferences.openCalendar")}
            </Link>
          </>
        }
      />
      {!teacher && !parent ? (
        <p className="text-muted-foreground">{t("conferences.notForYou")}</p>
      ) : slots.isPending ? (
        <Skeleton className="h-40" />
      ) : slots.isError ? (
        <p role="alert">{t("conferences.loadFailed")}</p>
      ) : (
        <>
          {parent && (
            <FamilySection
              students={me.students}
              slots={slots.data.filter((s) => s.studentIds.length > 0)}
            />
          )}
          {teacher && (
            <TeacherSection slots={slots.data.filter((s) => s.teacherId === me.person.id)} />
          )}
        </>
      )}
    </Page>
  );
}

export function FamilySection({
  students,
  slots,
}: {
  students: Person[];
  slots: ConferenceSlot[];
}) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const { book, cancel } = useConferenceChange();
  const busy = book.isPending || cancel.isPending;
  const bookKind = errorKind(book.error);
  // Another family may have taken the time a moment ago.
  const taken = ["conflict", "notFound"].includes(bookKind);
  // Or the family already has a meeting then; the server names which one.
  const clashWith = ConferenceClash.safeParse(
    book.error && "data" in book.error ? book.error.data : undefined,
  ).data?.clashWith;
  const clash = slots.find((s) => s.id === clashWith);

  const rows = students.flatMap((child) => {
    const mine = slots.filter((s) => s.studentIds.includes(child.id));
    const teachers = [...groupBy(mine, (s) => s.teacherId).values()];
    return teachers.map((list) => ({
      child,
      teacherName: list[0]?.teacherName ?? "",
      booked: list.find((s) => s.booking?.studentId === child.id),
      open: list.filter((s) => !s.booking),
    }));
  });

  return (
    <PageSection title={t("conferences.family.title")}>
      {(book.isError || cancel.isError) && (
        <ErrorText>
          {clash?.booking
            ? t("conferences.family.clash", {
                child: clash.booking.studentName,
                teacher: clash.teacherName,
                day: fmt.day(clash),
                time: fmt.time(clash),
              })
            : t(
                taken
                  ? "conferences.family.taken"
                  : // The time started while the page was open (issue 525).
                    bookKind === "badRequest"
                    ? "conferences.family.passed"
                    : "conferences.failed",
              )}
        </ErrorText>
      )}
      {!rows.length ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{t("conferences.family.none")}</EmptyTitle>
            <EmptyDescription>{t("conferences.family.noneHint")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul className="flex flex-col gap-4">
          {rows.map(({ child, teacherName, booked, open }) => (
            <li key={`${child.id}-${teacherName}`} className="rounded-xl border bg-card p-4">
              <h3 className="font-medium">
                {t("conferences.family.about", {
                  child: firstName(child),
                  teacher: teacherName,
                })}
              </h3>
              {booked ? (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                  <p>
                    {t("conferences.family.booked", {
                      day: fmt.day(booked),
                      time: fmt.time(booked),
                    })}
                  </p>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => cancel.mutate({ slotId: booked.id })}
                  >
                    {t("conferences.family.cancel")}
                  </Button>
                </div>
              ) : !open.length ? (
                <p className="mt-2 text-muted-foreground">{t("conferences.family.full")}</p>
              ) : (
                <>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {t("conferences.family.pick")}
                  </p>
                  {[...byDay(open)].map(([date, list]) => (
                    <div key={date} className="mt-3">
                      <p className="text-sm font-medium">{list[0] && fmt.day(list[0])}</p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {list.map((s) => (
                          <Button
                            key={s.id}
                            variant="outline"
                            size="sm"
                            disabled={busy}
                            aria-label={t("conferences.family.bookAt", {
                              day: fmt.day(s),
                              time: fmt.time(s),
                            })}
                            onClick={() => book.mutate({ slotId: s.id, studentId: child.id })}
                          >
                            {fmt.time(s)}
                          </Button>
                        ))}
                      </div>
                    </div>
                  ))}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </PageSection>
  );
}

function TeacherSection({ slots }: { slots: ConferenceSlot[] }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const me = useMe();
  const { offer, cancel } = useConferenceChange();
  const ids = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const noneRef = useRef<HTMLParagraphElement>(null);
  // After a row goes, focus moves to its neighbour's button, or to "no times" when none is left.
  const gone = useRef<{ id: string; next: string | null } | null>(null);
  useEffect(() => {
    const was = gone.current;
    if (!was || slots.some((s) => s.id === was.id)) return;
    gone.current = null;
    const next = was.next
      ? listRef.current?.querySelector<HTMLElement>(`[data-slot-id="${CSS.escape(was.next)}"]`)
      : null;
    (next ?? noneRef.current)?.focus();
  }, [slots]);
  const remove = (slotId: string) => {
    const i = slots.findIndex((s) => s.id === slotId);
    gone.current = { id: slotId, next: (slots[i + 1] ?? slots[i - 1])?.id ?? null };
    cancel.mutate(
      { slotId },
      {
        onError: () => {
          gone.current = null;
        },
      },
    );
  };

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (offer.isPending) return;
    const form = new FormData(e.currentTarget);
    const get = (key: string) => {
      const v = form.get(key);
      return typeof v === "string" ? v : "";
    };
    offer.mutate({
      date: get("date"),
      time: get("time"),
      minutes: Number(get("minutes")),
      count: Number(get("count")),
    });
  }

  const offerKind = errorKind(offer.error);
  const offerError =
    offerKind === "conflict"
      ? t("conferences.offer.overlap")
      : offerKind === "badRequest"
        ? t("conferences.offer.badTime")
        : t("conferences.offer.failed");

  return (
    <>
      <PageSection
        title={t("conferences.offer.title")}
        description={t("conferences.offer.description")}
      >
        <form onSubmit={submit} className="rounded-xl border bg-card p-4">
          <FieldGroup>
            <div className="grid grid-cols-2 gap-3">
              <Field>
                <FieldLabel htmlFor={`${ids}-date`}>{t("conferences.offer.date")}</FieldLabel>
                <Input
                  id={`${ids}-date`}
                  name="date"
                  type="date"
                  required
                  min={me.today}
                  defaultValue={me.today}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${ids}-time`}>{t("conferences.offer.time")}</FieldLabel>
                <Input id={`${ids}-time`} name="time" type="time" required defaultValue="15:00" />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${ids}-minutes`}>{t("conferences.offer.minutes")}</FieldLabel>
                <Input
                  id={`${ids}-minutes`}
                  name="minutes"
                  type="number"
                  inputMode="numeric"
                  required
                  min={5}
                  max={60}
                  step={5}
                  defaultValue="15"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${ids}-count`}>{t("conferences.offer.count")}</FieldLabel>
                <Input
                  id={`${ids}-count`}
                  name="count"
                  type="number"
                  inputMode="numeric"
                  required
                  min={1}
                  max={20}
                  defaultValue="4"
                />
              </Field>
            </div>
            {offer.isError && <ErrorText>{offerError}</ErrorText>}
            <div>
              <Button type="submit" disabled={offer.isPending}>
                {offer.isPending ? t("conferences.offer.saving") : t("conferences.offer.save")}
              </Button>
            </div>
          </FieldGroup>
        </form>
      </PageSection>
      <PageSection title={t("conferences.yours.title")}>
        {cancel.isError && <ErrorText>{t("conferences.failed")}</ErrorText>}
        <div ref={listRef}>
          {!slots.length ? (
            <p ref={noneRef} tabIndex={-1} className="text-muted-foreground outline-none">
              {t("conferences.yours.none")}
            </p>
          ) : (
            [...byDay(slots)].map(([date, list]) => (
              <div key={date} className="mb-4">
                <h3 className="mb-2 font-medium">{list[0] && fmt.day(list[0])}</h3>
                <ul className="divide-y rounded-xl border bg-card">
                  {list.map((s) => (
                    <li key={s.id} className="flex items-center justify-between gap-3 px-4 py-2">
                      <span>
                        <span className="tabular-nums">{fmt.time(s)}</span>{" "}
                        <span className={s.booking ? "" : "text-muted-foreground"}>
                          <bdi>{s.booking?.studentName ?? t("conferences.yours.open")}</bdi>
                        </span>
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        data-slot-id={s.id}
                        disabled={cancel.isPending}
                        aria-label={
                          s.booking
                            ? t("conferences.yours.cancelBookedAt", {
                                time: fmt.time(s),
                                student: s.booking.studentName,
                              })
                            : t("conferences.yours.removeAt", { time: fmt.time(s) })
                        }
                        onClick={() => remove(s.id)}
                      >
                        {s.booking
                          ? t("conferences.yours.cancelBooked")
                          : t("conferences.yours.remove")}
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </div>
      </PageSection>
    </>
  );
}
