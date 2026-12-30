import { Link, useNavigate, useBlocker } from "@tanstack/react-router";
import { ArrowLeftIcon, ChevronRightIcon, LockIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  errorKind,
  hasRole,
  holds,
  mayCallOff,
  mayManageGroups,
  type GroupKind,
  type GroupPerson,
  type GroupSchedule,
  type ListedGroup,
  type PersonId,
  type StudentGroup,
} from "@school-os/contract";
import { Alert, AlertDescription } from "@school-os/ui/components/alert";
import { cn } from "@school-os/ui/lib/utils";
import { Button, buttonVariants } from "@school-os/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@school-os/ui/components/dialog";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Input } from "@school-os/ui/components/input";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { Page, PageHeader } from "@school-os/ui/components/page";
import { QueryError } from "@school-os/ui/components/query-error";
import { Reopenable, SaveProblem, useVersionedSave } from "@school-os/ui/components/save-problem";
import { toast } from "@school-os/ui/components/toast";
import { clock, gradeName, longDate, personName } from "@school-os/ui/lib/format";
import { statusIcon } from "@school-os/ui/lib/icons";

import { CallOffDialog, GroupDialog, StudentsDialog } from "./group-dialogs.tsx";
import { dayName, kindNameIn, useKindName } from "./group-text.ts";
import {
  useAllowGroupAttendance,
  useAllowGroupRunners,
  useLoadGroups,
  useGroup,
  useGroupRecipients,
  useGroupRegisterToday,
  useGroups,
  useKeptGroup,
  useMe,
  usePutBack,
  useRestoreGroup,
  useSaveGroupKinds,
  useSetGroupAttendance,
  useUndoStudents,
} from "../hooks.ts";

/** What just happened, said on the page with its Undo where there is one. */
type Flash =
  | { kind: "made"; name: string }
  | { kind: "students"; changeId: string; count: number; name: string }
  | { kind: "undone"; messageSent: boolean }
  | { kind: "calledOff"; already: boolean; date: string }
  | { kind: "putBack"; date: string }
  | { kind: "deleted"; id: string; name: string };
/** A flash for the page a change leads to: only for whoever made the change (View as). */
let carried: { personId: PersonId; flash: Flash } | undefined;

function useFlash(personId: PersonId) {
  const [flash, setFlash] = useState(() =>
    carried?.personId === personId ? carried.flash : undefined,
  );
  useEffect(() => () => void (carried = undefined), []);
  return [flash, setFlash] as const;
}

function FlashLine({ text, onUndo, busy }: { text: string; onUndo?: () => void; busy: boolean }) {
  const { t } = useTranslation();
  const button = useRef<HTMLButtonElement>(null);
  const line = useRef<HTMLDivElement>(null);
  // A frame later: the pop-up that closed gives focus back to its trigger first.
  useEffect(() => {
    const frame = requestAnimationFrame(() => (button.current ?? line.current)?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <div
      ref={line}
      tabIndex={-1}
      className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <statusIcon.done aria-hidden="true" className="size-4 shrink-0" />
      <output className="min-w-0 break-words">{text}</output>
      {onUndo && (
        <Button ref={button} variant="outline" size="sm" disabled={busy} onClick={onUndo}>
          {t("groups.undo")}
        </Button>
      )}
    </div>
  );
}

/** "Today, 3:30 PM to 4:30 PM · Gym": when a group meets next, or why it has nothing to show. */
function useWhen(today: string) {
  const { t, i18n } = useTranslation();
  const day = (date: string) => {
    const away = (Date.parse(date) - Date.parse(today)) / 86_400_000;
    if (away === 0) return t("groups.today");
    if (away === 1) return t("groups.tomorrow");
    // Past a week a weekday alone would read as this week's.
    return new Intl.DateTimeFormat(i18n.language, {
      weekday: "long",
      ...(away >= 7 && { month: "long", day: "numeric" }),
      timeZone: "UTC",
    }).format(new Date(`${date}T00:00:00Z`));
  };
  const hours = (s: GroupSchedule) =>
    t("groups.hours", { from: clock(s.startsAt), to: clock(s.endsAt) });
  /** "Not meeting today", for a called-off day. */
  const off = (date: string) => {
    const away = (Date.parse(date) - Date.parse(today)) / 86_400_000;
    return away === 0
      ? t("groups.offToday")
      : away === 1
        ? t("groups.offTomorrow")
        : t("groups.offOn", { day: day(date) });
  };
  const next = (g: ListedGroup) =>
    g.next && g.schedule
      ? [`${day(g.next)}${t("groups.comma")}${hours(g.schedule)}`, g.schedule.room]
          .filter(Boolean)
          .join(" · ")
      : t(g.schedule ? "groups.noMore" : "groups.noSchedule");
  return {
    day,
    hours,
    off,
    none: (s: GroupSchedule | null) => t(s ? "groups.noMore" : "groups.noSchedule"),
    line: (g: ListedGroup) => {
      // A called-off meeting sooner than the next one is said first.
      const [first] = g.calledOff;
      return first && (!g.next || first.date < g.next)
        ? `${off(first.date)} · ${next(g)}`
        : next(g);
    },
  };
}

/** Soonest next meeting first; groups with none last, by name. */
const bySoonest = (lang: string) => (a: ListedGroup, b: ListedGroup) =>
  (a.next ?? "9999").localeCompare(b.next ?? "9999") ||
  (a.next ? (a.schedule?.startsAt ?? 0) - (b.schedule?.startsAt ?? 0) : 0) ||
  a.name.localeCompare(b.name, lang);

const useList = () => {
  const { i18n } = useTranslation();
  return (items: string[]) =>
    new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(items);
};

/** The named people's names, in the reader's order. */
// Names only fill rows drawn once the groups have loaded.
function useNames(people: GroupPerson[] = []) {
  const { i18n } = useTranslation();
  const byId = new Map(people.map((p) => [p.id, p]));
  return (ids: PersonId[]) =>
    ids
      .flatMap((id) => {
        const p = byId.get(id);
        return p ? [personName(p)] : [];
      })
      .toSorted((a, b) => a.localeCompare(b, i18n.language));
}

type Section = {
  id: string;
  title?: string | undefined;
  /** Why the section is empty, when it shows anyway. */
  empty?: string | undefined;
  note?: string | undefined;
  groups: ListedGroup[];
  /** Who is in a row: names of the viewer's own, or how many. */
  who: (g: ListedGroup) => string | undefined;
};

/**
 * Groups that aren't classes (issue 483), each with its next meeting (issue 962). Parents see which
 * of their children are in each, staff the ones they run and then their students', and whoever sees
 * them all, by kind. The server decides what each person gets.
 */
export function GroupsPage() {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const groups = useGroups();
  const kindName = useKindName();
  const list = useList();
  const [making, setMaking] = useState(false);
  const navigate = useNavigate();
  const restore = useRestoreGroup();
  const [flash, setFlash] = useFlash(me.person.id);
  const manages = mayManageGroups(me.person);
  const data = groups.data;
  const names = useNames(data?.people);
  const when = useWhen(data?.today ?? "");

  const count = (g: ListedGroup) => t("groups.students", { count: g.studentIds.length });
  const byKind = manages || holds(me.person, "viewStudents");
  const teacher = hasRole(me.person, "teacher");

  const sections = (): Section[] => {
    if (!data) return [];
    const sorted = data.groups.toSorted(bySoonest(i18n.language));
    if (byKind) {
      const known = new Set(data.kinds.map((k) => k.id));
      return [...data.kinds, undefined].map((kind) => ({
        id: kind?.id ?? "other",
        title: kindName(kind),
        note: kind?.private === false ? undefined : t("groups.privateKindNote"),
        groups: sorted.filter((g) => (kind ? g.kindId === kind.id : !known.has(g.kindId))),
        who: count,
      }));
    }
    const runs = sorted.filter((g) => g.runs);
    const rest = sorted.filter((g) => !runs.includes(g));
    const taught = rest.filter((g) => g.yourStudents.length > 0);
    const children = rest.filter((g) => !taught.includes(g) && g.yourChildren.length > 0);
    const others = rest.filter((g) => !taught.includes(g) && !children.includes(g));
    // A family or a student has one plain list.
    const headed = teacher || runs.length > 0;
    return [
      {
        id: "run",
        title: t("groups.youRun"),
        empty: teacher ? t("groups.runNone") : undefined,
        groups: runs,
        who: count,
      },
      {
        id: "students",
        title: t("groups.yourStudentsIn"),
        groups: taught,
        who: (g) => list(names(g.yourStudents)),
      },
      {
        id: "children",
        title: headed ? t("groups.yourChildrenIn") : undefined,
        groups: children,
        who: (g) => list(names(g.yourChildren)),
      },
      {
        id: "others",
        title: headed ? t("groups.otherGroups") : undefined,
        groups: others,
        who: (g) => (teacher ? count(g) : undefined),
      },
    ];
  };
  const shown = sections().filter((s) => s.groups.length > 0 || s.empty);

  return (
    <Page>
      <PageHeader
        title={t("groups.title")}
        description={t("groups.description")}
        actions={
          manages && data && <Button onClick={() => setMaking(true)}>{t("groups.new")}</Button>
        }
      />
      {flash?.kind === "deleted" && (
        <FlashLine
          text={t("groups.deletedUndo", { name: flash.name })}
          busy={restore.isPending}
          onUndo={() =>
            restore.mutate(
              { id: flash.id },
              {
                onSuccess: () => {
                  setFlash(undefined);
                  toast.add({ title: t("groups.restored", { name: flash.name }), type: "success" });
                },
              },
            )
          }
        />
      )}
      {restore.isError && (
        <ErrorText>
          {errorKind(restore.error) === "groupKindUnknown"
            ? t("groups.restoreKindGone")
            : t(`errors.${errorKind(restore.error)}`)}
        </ErrorText>
      )}
      {!data ? (
        groups.isError ? (
          <QueryError kind={errorKind(groups.error)} onRetry={groups.refetch} />
        ) : (
          <ListSkeleton rows={3} />
        )
      ) : data.groups.length === 0 ? (
        <p className="rounded-xl border border-dashed p-4 text-muted-foreground">
          {t(
            manages
              ? "groups.emptyManager"
              : teacher || holds(me.person, "viewStudents")
                ? "groups.empty"
                : hasRole(me.person, "parent")
                  ? "groups.emptyFamily"
                  : hasRole(me.person, "student")
                    ? "groups.emptyStudent"
                    : "groups.emptyRole",
          )}
        </p>
      ) : (
        shown.map((section) => (
          <section
            key={section.id}
            aria-labelledby={section.title ? `groups-${section.id}` : undefined}
            aria-label={section.title ? undefined : t("groups.title")}
            className="flex flex-col gap-2"
          >
            {section.title && (
              <h2 id={`groups-${section.id}`} className="font-heading text-lg font-semibold">
                <bdi>{section.title}</bdi>
              </h2>
            )}
            {section.groups.length === 0 ? (
              <p className="rounded-xl border border-dashed p-4 text-muted-foreground">
                {section.empty}
              </p>
            ) : (
              <ul className="divide-y overflow-hidden rounded-xl border bg-card">
                {section.groups.map((group) => {
                  const who = section.who(group);
                  return (
                    <li key={group.id}>
                      <Link
                        to="/groups/$groupId"
                        params={{ groupId: group.id }}
                        className="flex min-h-11 items-center gap-3 p-4 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      >
                        <span className="flex min-w-0 flex-1 flex-col break-words">
                          <span className="font-medium">
                            <bdi>{group.name}</bdi>
                          </span>
                          <span className="text-sm text-muted-foreground">{when.line(group)}</span>
                          {who && (
                            <span className="text-sm text-muted-foreground">
                              <bdi>{who}</bdi>
                            </span>
                          )}
                        </span>
                        {data.kinds.find((k) => k.id === group.kindId)?.private !== false && (
                          <span className="flex shrink-0 items-center gap-1 text-sm text-muted-foreground">
                            <LockIcon aria-hidden="true" className="size-4" />
                            {t("groups.privateShort")}
                          </span>
                        )}
                        <ChevronRightIcon
                          aria-hidden="true"
                          className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
                        />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
            {section.note && section.groups.length > 0 && (
              <p className="text-sm text-muted-foreground">{section.note}</p>
            )}
          </section>
        ))
      )}
      {manages && data && (
        <Link
          to="/groups/settings"
          className="self-start text-sm font-medium text-primary underline"
        >
          {t("groups.settingsTitle")}
        </Link>
      )}
      {making && data && (
        <GroupDialog
          group={undefined}
          kinds={data.kinds}
          people={data.people}
          onClose={() => setMaking(false)}
          onSaved={(saved) => {
            carried = { personId: me.person.id, flash: { kind: "made", name: saved.name } };
            setMaking(false);
            void navigate({ to: "/groups/$groupId", params: { groupId: saved.id } });
          }}
        />
      )}
    </Page>
  );
}

/** The back link every page below Groups starts with. */
function BackToGroups() {
  const { t } = useTranslation();
  return (
    <Link
      to="/groups"
      className="inline-flex min-h-6 items-center gap-1 self-start text-sm text-primary underline"
    >
      <ArrowLeftIcon aria-hidden="true" className="size-4 rtl:rotate-180" />
      {t("groups.title")}
    </Link>
  );
}

/**
 * One group (issue 962): when it meets next, the weekly times, who runs it and the students this
 * person may see, with "Take attendance" as the one main button on a meeting day for its staff.
 */
export function GroupPage({ groupId }: { groupId: string }) {
  // A new page per group: what one group's page said, with its Undo, never shows on another's.
  return <OneGroup key={groupId} groupId={groupId} />;
}

function OneGroup({ groupId }: { groupId: string }) {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const query = useGroup(groupId);
  const kindName = useKindName();
  const list = useList();
  const navigate = useNavigate();
  const setAttendance = useSetGroupAttendance();
  const [editing, setEditing] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [callingOff, setCallingOff] = useState(false);
  const putBack = usePutBack();
  const undo = useUndoStudents();
  const [flash, setFlash] = useFlash(me.person.id);
  const data = query.data;
  const group = data?.groups[0];
  const names = useNames(data?.people);
  const when = useWhen(data?.today ?? "");

  const manages = mayManageGroups(me.person);
  const runs = !!group?.runs;
  const families = useGroupRecipients(groupId, !!group && (runs || manages));
  const takes =
    !!data?.attendance && !!group?.takesAttendance && (runs || data.officeMarks.includes(group.id));
  const register = useGroupRegisterToday(groupId, takes);

  // Outside the guard below, at the same place in both: a group someone deleted must not take what
  // was typed with it before the person has read that it was deleted.
  const found = useKeptGroup(query, groupId);
  const edited = found?.groups[0];
  const editor = editing && found && edited && (
    <GroupDialog
      group={edited}
      kinds={found.kinds}
      people={found.people}
      onClose={() => setEditing(false)}
      onSaved={(saved) => {
        toast.add({ title: t("groups.saved", { name: saved.name }), type: "success" });
        setEditing(false);
      }}
      onDeleted={() => {
        carried = {
          personId: me.person.id,
          flash: { kind: "deleted", id: edited.id, name: edited.name },
        };
        void navigate({ to: "/groups" });
      }}
    />
  );
  if (!data || !group)
    return (
      <>
        <Page>
          <BackToGroups />
          {query.isError ? (
            <QueryError kind={errorKind(query.error)} onRetry={query.refetch} />
          ) : (
            <ListSkeleton rows={3} />
          )}
        </Page>
        {editor}
      </>
    );

  const kind = data.kinds.find((k) => k.id === group.kindId);
  const isPrivate = kind?.private !== false;
  // Whoever gets the whole list; everyone else gets only theirs, and never a count (docs/privacy.md).
  const everyone =
    runs ||
    manages ||
    holds(me.person, "viewStudents") ||
    (hasRole(me.person, "teacher") && !isPrivate);
  const byId = new Map(data.people.map((p) => [p.id, p]));
  const students = group.studentIds
    .flatMap((id) => byId.get(id) ?? [])
    .toSorted((a, b) => personName(a).localeCompare(personName(b), i18n.language));
  const heading = everyone
    ? t("groups.students", { count: students.length })
    : group.yourStudents.length > 0
      ? t("groups.yourStudentsInIt")
      : group.yourChildren.length > 0
        ? t("groups.yourChildrenInIt")
        : t("groups.youAreIn");
  const parents = new Map(
    families.data?.students.map((f) => [f.student.id, list(f.guardians.map(personName))]),
  );
  const mayMessage = !!families.data?.students.some((f) => f.guardians.length);
  // Holds the button's place: a row that came later would move the page under a press (issue 998).
  const mayMessageSoon = families.isLoading && group.studentIds.length > 0;
  const loadError = (q: { error: unknown; refetch: () => unknown }) => (
    <QueryError kind={errorKind(q.error)} onRetry={() => void q.refetch()} />
  );
  const s = group.schedule;
  const weekly = s
    ? [
        t("groups.everyWeek", {
          days: list(s.days.map((d) => dayName(d, i18n.language, "long"))),
          hours: when.hours(s),
        }),
        s.startsOn && s.startsOn > data.today && t("groups.from", { date: longDate(s.startsOn) }),
        s.endsOn && t("groups.until", { date: longDate(s.endsOn) }),
      ]
        .filter(Boolean)
        .join(t("groups.comma"))
    : undefined;
  const nextDetail =
    group.next && s
      ? [
          s.room,
          Date.parse(group.next) - Date.parse(data.today) > 86_400_000 && longDate(group.next),
        ]
          .filter(Boolean)
          .join(" · ")
      : undefined;
  const taking = takes && register.data?.meets && register.data.entries.length > 0;
  const mayStop = mayCallOff(me.person, group.runs);
  const mayChange = group.mayChangeStudents;
  // With nobody in it, choosing the students is the next thing to do.
  const first = mayChange && group.studentIds.length === 0 && !taking;

  return (
    <>
      <Page>
        <BackToGroups />
        <PageHeader
          title={group.name}
          description={`${kindName(kind)} · ${t("groups.runByNames", {
            names: list(names([...new Set([group.ownerId, ...group.staffIds])])),
          })}`}
          actions={
            first ? (
              <Button onClick={() => setChoosing(true)}>{t("groups.addStudents")}</Button>
            ) : (
              taking &&
              (register.data?.taken ? (
                <span className="flex flex-wrap items-center gap-2 text-sm">
                  <statusIcon.done aria-hidden="true" className="size-4" />
                  {t("groups.attendanceTaken")}
                  <Link
                    to="/groups/$groupId/attendance"
                    params={{ groupId: group.id }}
                    aria-label={t("groups.changeAttendanceNamed", { name: group.name })}
                    className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
                  >
                    {t("groups.change")}
                  </Link>
                </span>
              ) : (
                <Link
                  to="/groups/$groupId/attendance"
                  params={{ groupId: group.id }}
                  aria-label={t("groups.takeAttendanceNamed", { name: group.name })}
                  className={buttonVariants({})}
                >
                  {t("groups.takeAttendance")}
                </Link>
              ))
            )
          }
        />
        {flash && flash.kind !== "deleted" && (
          <FlashLine
            key={
              flash.kind === "students"
                ? flash.changeId
                : "date" in flash
                  ? `${flash.kind}-${flash.date}`
                  : flash.kind
            }
            text={
              flash.kind === "made"
                ? t("groups.made", { name: flash.name })
                : flash.kind === "students"
                  ? t("groups.studentsSaved", { count: flash.count, name: flash.name })
                  : flash.kind === "calledOff"
                    ? t(flash.already ? "groups.alreadyOff" : "groups.calledOff")
                    : flash.kind === "putBack"
                      ? t("groups.putBack")
                      : t(flash.messageSent ? "groups.undoneSent" : "groups.undone")
            }
            busy={undo.isPending}
            {...(flash.kind === "students" && {
              onUndo: () =>
                undo.mutate(
                  { id: group.id, changeId: flash.changeId },
                  {
                    onSuccess: ({ messageSent }) => setFlash({ kind: "undone", messageSent }),
                  },
                ),
            })}
          />
        )}
        {undo.isError && <ErrorText>{t(`errors.${errorKind(undo.error)}`)}</ErrorText>}
        {putBack.isError && <ErrorText>{t(`errors.${errorKind(putBack.error)}`)}</ErrorText>}
        {group.calledOff.length > 0 && (
          <ul aria-label={t("groups.calledOffList")} className="flex flex-col gap-2">
            {group.calledOff.map((c) => (
              <li key={c.changeId} className="rounded-xl border bg-card p-4 sm:p-5">
                <p className="flex items-center gap-2 font-heading text-xl font-bold">
                  <statusIcon.warning aria-hidden="true" className="size-5 shrink-0" />
                  {when.off(c.date)}
                </p>
                <p className="text-muted-foreground">{longDate(c.date)}</p>
                {c.reason && (
                  <p dir="auto" className="break-words">
                    {c.reason}
                  </p>
                )}
                {mayStop && !c.over && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-3"
                    disabled={putBack.isPending}
                    aria-label={t("groups.onAfterAllNamed", { date: longDate(c.date) })}
                    onClick={() =>
                      putBack.mutate(
                        { id: group.id, changeId: c.changeId },
                        { onSuccess: () => setFlash({ kind: "putBack", date: c.date }) },
                      )
                    }
                  >
                    {t("groups.onAfterAll")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        <section aria-labelledby="group-next" className="rounded-xl border bg-card p-4 sm:p-5">
          <h2 id="group-next" className="text-sm text-muted-foreground">
            {t("groups.nextMeeting")}
          </h2>
          <p className="font-heading text-xl font-bold">
            {group.next && s
              ? `${when.day(group.next)}${t("groups.comma")}${when.hours(s)}`
              : when.none(s)}
          </p>
          {nextDetail && <p className="text-muted-foreground break-words">{nextDetail}</p>}
          {weekly && <p className="mt-3 text-sm text-muted-foreground">{weekly}</p>}
          {mayStop && group.next && (
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => setCallingOff(true)}
            >
              {t("groups.callOff")}
            </Button>
          )}
        </section>
        {/* Above everything the families' names change when they come: a late answer never moves it from
            under a finger (issue 998). It waits for the register, whose button can move it. */}
        {data.attendance && ((runs && group.ownerId === me.person.id) || manages) && (
          <label className="flex min-h-6 items-center gap-3 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={group.takesAttendance}
              disabled={setAttendance.isPending || register.isLoading}
              onChange={(e) =>
                setAttendance.mutate(
                  { id: group.id, on: e.target.checked },
                  {
                    onError: (error) =>
                      toast.add({ title: t(`errors.${errorKind(error)}`), type: "error" }),
                  },
                )
              }
            />
            {t("groups.takesAttendance")}
          </label>
        )}
        {register.isError && !register.data && loadError(register)}
        {families.isError && !families.data && loadError(families)}
        {families.data?.some && (
          <p className="text-sm text-muted-foreground">{t("groups.notEveryFamily")}</p>
        )}
        {/* Loaded only for who runs or manages it. Never says why, or about whom. */}
        {families.data && !families.data.some && !mayMessage && students.length > 0 && (
          <p className="text-sm text-muted-foreground">{t("groups.noFamily")}</p>
        )}
        {(mayMessage || mayMessageSoon || manages) && (
          <div className="flex flex-wrap gap-2">
            {mayMessageSoon && (
              <Button variant="outline" disabled>
                {t("groups.messageFamilies")}
              </Button>
            )}
            {mayMessage && (
              <Link
                to="/inbox"
                search={{ compose: true, group: group.id }}
                className={cn(buttonVariants({ variant: "outline" }))}
              >
                {t("groups.messageFamilies")}
              </Link>
            )}
            {manages && (
              <Button variant="outline" onClick={() => setEditing(true)}>
                {t("groups.changeGroup")}
              </Button>
            )}
          </div>
        )}
        <section aria-labelledby="group-students" className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="group-students" className="font-heading text-lg font-semibold">
              {heading}
            </h2>
            {mayChange && !first && (
              <Button variant="outline" size="sm" onClick={() => setChoosing(true)}>
                {t("groups.changeStudents")}
              </Button>
            )}
          </div>
          {students.length === 0 ? (
            <p className="rounded-xl border border-dashed p-4 text-muted-foreground">
              {t("groups.noStudents")}
            </p>
          ) : (
            <ul className="divide-y rounded-xl border bg-card">
              {students.map((p) => (
                <li key={p.id} className="flex flex-col p-4 break-words">
                  <span className="font-medium">
                    <bdi>{personName(p)}</bdi>
                  </span>
                  <span className="text-sm text-muted-foreground">
                    <bdi>
                      {[p.gradeLevel !== undefined && gradeName(p.gradeLevel), parents.get(p.id)]
                        .filter(Boolean)
                        .join(" · ")}
                    </bdi>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {isPrivate && (
            <p className="flex items-start gap-2 text-sm text-muted-foreground">
              <LockIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              {t(
                everyone || group.yourStudents.length > 0
                  ? "groups.private"
                  : "groups.privateFamily",
              )}
            </p>
          )}
        </section>
        {callingOff && (
          <CallOffDialog
            group={group}
            onClose={() => setCallingOff(false)}
            onSaved={({ already, date }) => {
              setCallingOff(false);
              setFlash({ kind: "calledOff", already, date });
            }}
          />
        )}
        {choosing && (
          <StudentsDialog
            group={group}
            onClose={() => setChoosing(false)}
            onSaved={({ changeId, count }) => {
              setChoosing(false);
              setFlash({ kind: "students", changeId, count, name: group.name });
            }}
          />
        )}
      </Page>
      {editor}
    </>
  );
}

/** The school's group kinds and its attendance switch, for people who manage groups (issue 962). */
export function GroupSettingsPage() {
  const { t } = useTranslation();
  const me = useMe();
  const groups = useGroups();
  const allow = useAllowGroupAttendance();
  const runners = useAllowGroupRunners();
  const manages = mayManageGroups(me.person);
  const data = groups.data;

  return (
    <Page>
      <BackToGroups />
      <PageHeader title={t("groups.settingsTitle")} description={t("groups.kindsHelp")} />
      {!manages ? (
        <QueryError kind="forbidden" onRetry={groups.refetch} />
      ) : !data ? (
        groups.isError ? (
          <QueryError kind={errorKind(groups.error)} onRetry={groups.refetch} />
        ) : (
          <ListSkeleton rows={3} />
        )
      ) : (
        <>
          <section aria-labelledby="group-kinds" className="flex max-w-2xl flex-col gap-3">
            <h2 id="group-kinds" className="font-heading text-lg font-semibold">
              {t("groups.kindsTitle")}
            </h2>
            <Reopenable current={data}>
              {(opened, reopen) => (
                <KindsForm
                  opened={opened}
                  kinds={data.kinds}
                  groups={data.groups}
                  reopen={reopen}
                />
              )}
            </Reopenable>
          </section>
          <div className="flex max-w-2xl items-start gap-3 rounded-xl border bg-card p-4">
            <input
              id="allow-group-runners"
              type="checkbox"
              className="mt-0.5 size-4 shrink-0 accent-primary"
              aria-describedby="allow-group-runners-help"
              checked={data.runnersChange}
              disabled={runners.isPending}
              onChange={(e) =>
                runners.mutate(
                  { allowed: e.target.checked },
                  {
                    onError: (error) =>
                      toast.add({ title: t(`errors.${errorKind(error)}`), type: "error" }),
                  },
                )
              }
            />
            <div>
              <label htmlFor="allow-group-runners" className="font-medium">
                {t("groups.runnersTitle")}
              </label>
              <p id="allow-group-runners-help" className="text-sm text-muted-foreground">
                {t("groups.runnersHelp")}
              </p>
            </div>
          </div>
          <div className="flex max-w-2xl items-start gap-3 rounded-xl border bg-card p-4">
            <input
              id="allow-group-attendance"
              type="checkbox"
              className="mt-0.5 size-4 shrink-0 accent-primary"
              aria-describedby="allow-group-attendance-help"
              checked={data.attendance}
              disabled={allow.isPending}
              onChange={(e) =>
                allow.mutate(
                  { allowed: e.target.checked },
                  {
                    onError: (error) =>
                      toast.add({ title: t(`errors.${errorKind(error)}`), type: "error" }),
                  },
                )
              }
            />
            <div>
              <label htmlFor="allow-group-attendance" className="font-medium">
                {t("groups.allowAttendance")}
              </label>
              <p id="allow-group-attendance-help" className="text-sm text-muted-foreground">
                {t("groups.allowAttendanceHelp")}
              </p>
            </div>
          </div>
        </>
      )}
    </Page>
  );
}

/** Groups and kinds as the list answers. */
type GroupData = Awaited<ReturnType<ReturnType<typeof useLoadGroups>>>;

/**
 * The kinds as typed, trimmed, with a starting kind left unchanged keeping its stored name, so
 * saving in Arabic doesn't rename "Support" to "دعم" for everyone. Names must differ as stored and
 * as shown in every language (`shownIn`): a new "دعم" beside Support reads as two "دعم" in Arabic.
 */
export function kindsToSave(
  rows: GroupKind[],
  before: GroupKind[],
  shown: (kind: GroupKind) => string,
  shownIn: ((kind: GroupKind) => string)[],
): { kind: "ok"; kinds: GroupKind[] } | { kind: "noName" | "sameName" } {
  const kinds = rows.map((r) => {
    const was = before.find((k) => k.id === r.id);
    const name = r.name.trim();
    // The box may still show the name in the language it opened in.
    const same = was && [shown, ...shownIn].some((in_) => name === in_(was));
    return { ...r, name: same ? was.name : name };
  });
  const clash = (names: string[]) =>
    new Set(names.map((n) => n.trim().toLowerCase())).size !== names.length;
  if (kinds.some((k) => !k.name)) return { kind: "noName" };
  if ([(k: GroupKind) => k.name, ...shownIn].some((name) => clash(kinds.map(name))))
    return { kind: "sameName" };
  return { kind: "ok", kinds };
}

/**
 * Rename, add and remove the school's group kinds, and mark one private (issue 512). A kind groups
 * still use can't be removed, and making a private kind open warns first, since it shows that
 * kind's members to more staff (docs/privacy.md).
 */
function KindsForm({
  opened,
  kinds,
  groups,
  reopen,
}: {
  /** The list as the form opened. */
  opened: GroupData;
  /** As stored now, to say what is still unsaved. */
  kinds: GroupKind[];
  groups: StudentGroup[];
  reopen: (theirs: GroupData) => void;
}) {
  const { t, i18n } = useTranslation();
  const kindName = useKindName();
  const save = useSaveGroupKinds();
  const loadGroups = useLoadGroups();
  const shownIn = Object.keys(i18n.options.resources ?? {}).map((lng) =>
    kindNameIn(i18n.getFixedT(lng)),
  );
  const ids = useId();
  // A starting kind shows in the reader's language; saved unchanged, it keeps its stored name.
  const asShown = (list: GroupKind[]) => list.map((k) => ({ ...k, name: kindName(k) }));
  // The list the boxes were filled from. A later refresh mustn't change what a name in them means.
  const [filled, setFilled] = useState(opened.kinds);
  const [rows, setRows] = useState(() => asShown(opened.kinds));
  // A kind someone else put a group in can't be left out, so it joins both lists as first shown.
  const missing = kinds.filter(
    (k) => groups.some((g) => g.kindId === k.id) && !rows.some((r) => r.id === k.id),
  );
  if (missing.length > 0) {
    setFilled([...filled.filter((f) => !missing.some((m) => m.id === f.id)), ...missing]);
    setRows([...rows, ...asShown(missing)]);
  }
  const [problem, setProblem] = useState<string>();
  const words = (list: GroupKind[]) =>
    JSON.stringify(list.map((k) => [k.id, k.name.trim(), k.private]));
  const edited = kindsToSave(rows, filled, kindName, shownIn);
  const unsaved = edited.kind !== "ok" || words(edited.kinds) !== words(filled);
  // Asks before a link, the back button, a reload or a closed tab drops the changes.
  const leaving = useBlocker({
    shouldBlockFn: () => unsaved,
    enableBeforeUnload: () => unsaved,
    withResolver: true,
  });
  const update = (id: string, change: Partial<GroupKind>) => {
    setRows(rows.map((r) => (r.id === id ? { ...r, ...change } : r)));
    setProblem(undefined);
  };

  const send = (version: string | undefined) => {
    const out = kindsToSave(rows, filled, kindName, shownIn);
    if (out.kind !== "ok") {
      setProblem(t(out.kind === "noName" ? "groups.kindNameNeeded" : "groups.kindNameTaken"));
      return;
    }
    save.mutate(
      { kinds: out.kinds, version },
      {
        onSuccess: (saved) => {
          versioned.saved(saved.version);
          setFilled(saved.kinds);
          toast.add({ title: t("groups.kindsSaved"), type: "success" });
        },
      },
    );
  };
  const versioned = useVersionedSave({
    opened: opened.kindsVersion,
    error: save.error,
    saving: save.isPending,
    load: loadGroups,
    reopen,
    send,
  });

  return (
    <form
      noValidate
      className="flex flex-col gap-5 rounded-xl border bg-card p-4"
      onSubmit={(e) => {
        e.preventDefault();
        versioned.save();
      }}
    >
      <ul inert={versioned.loading} className="flex flex-col gap-4">
        {rows.map((row, i) => {
          const inUse = groups.some((g) => g.kindId === row.id);
          const wasPrivate = kinds.find((k) => k.id === row.id)?.private === true;
          return (
            <li key={row.id} className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-3">
                <Input
                  className="min-w-40 flex-1"
                  dir="auto"
                  maxLength={60}
                  aria-label={t("groups.kindNameLabel", { n: i + 1 })}
                  value={row.name}
                  onChange={(e) => update(row.id, { name: e.target.value })}
                />
                <label className="flex min-h-6 items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    aria-label={t("groups.kindPrivateNamed", { name: row.name || i + 1 })}
                    checked={row.private}
                    onChange={(e) => update(row.id, { private: e.target.checked })}
                  />
                  {t("groups.kindPrivate")}
                </label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={inUse || rows.length === 1}
                  aria-label={t("groups.removeKind", { name: row.name || i + 1 })}
                  aria-describedby={inUse ? `${ids}-${row.id}-used` : undefined}
                  onClick={() => setRows(rows.filter((r) => r.id !== row.id))}
                >
                  {t("groups.remove")}
                </Button>
              </div>
              {inUse && (
                <p id={`${ids}-${row.id}-used`} className="text-sm text-muted-foreground">
                  {t("groups.kindInUse")}
                </p>
              )}
              {wasPrivate && !row.private && (
                <Alert>
                  <AlertDescription>{t("groups.openWarning")}</AlertDescription>
                </Alert>
              )}
            </li>
          );
        })}
      </ul>
      {rows.length < 20 && (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          onClick={() =>
            // A new kind starts private, the safer choice. No crypto.randomUUID: it needs HTTPS.
            setRows([
              ...rows,
              { id: `kind-${Date.now().toString(36)}-${rows.length}`, name: "", private: true },
            ])
          }
        >
          {t("groups.addKind")}
        </Button>
      )}
      {problem && <ErrorText>{problem}</ErrorText>}
      {/* An open kind shows its members to more staff, also where the other version had closed it. */}
      <SaveProblem
        of={versioned}
        refused={t(`errors.${errorKind(save.error)}`)}
        note={rows.some((r) => !r.private) && t("groups.mineKinds")}
      />
      <Button type="submit" className="self-start" disabled={save.isPending || versioned.blocked}>
        {t("groups.saveKinds")}
      </Button>
      {leaving.status === "blocked" && (
        <Dialog open onOpenChange={(open) => !open && leaving.reset()}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("groups.leaveKinds")}</DialogTitle>
              <DialogDescription>{t("groups.leaveKindsHelp")}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={leaving.proceed}>
                {t("groups.leave")}
              </Button>
              <Button type="button" onClick={leaving.reset}>
                {t("groups.stay")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </form>
  );
}
