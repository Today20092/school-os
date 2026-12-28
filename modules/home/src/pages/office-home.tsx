import { Link } from "@tanstack/react-router";
import { ExternalLinkIcon, PhoneIcon } from "lucide-react";
import { cn } from "@school-os/ui/lib/utils";
import { useTranslation } from "react-i18next";
import { Badge } from "@school-os/ui/components/badge";
import { buttonVariants } from "@school-os/ui/components/button";
import { Alert, AlertDescription, AlertTitle } from "@school-os/ui/components/alert";
import { Page, PageHeader, PageSection } from "@school-os/ui/components/page";
import { messageIcon, statusIcon } from "@school-os/ui/lib/icons";

import {
  addDays,
  clock,
  firstName,
  gradeName,
  greetingKey,
  longDate,
  personName,
  time,
} from "@school-os/ui/lib/format";
import {
  alertNoticeId,
  canAnnounce,
  mayPostToStaff,
  errorKind,
  holds,
  mayInClass,
  sectionsHeld,
  STARTER_ROLES,
} from "@school-os/contract";
import {
  CorrectReason,
  ExportRegister,
  ReasonForm,
  useReasonWords,
} from "@school-os/module-attendance";
import { OwnChildAway } from "../widgets/absence-item.tsx";
import { AnnouncementList } from "../widgets/announcement-list.tsx";
import { NewAnnouncementButton } from "../widgets/announcement-form.tsx";
import { UpcomingEvents } from "../widgets/upcoming-events.tsx";
import { StaffAlerts } from "../widgets/staff-alerts.tsx";
import { StaffLinks } from "../widgets/staff-links.tsx";
import { OfficeNeeds } from "../widgets/step-needs.tsx";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { QueryError } from "@school-os/ui/components/query-error";
import {
  useAbsencesToday,
  useOnline,
  useAnnouncements,
  useEvents,
  useLatestAlert,
  useMe,
  useSections,
} from "../hooks.ts";

/**
 * The office starts the day with absences: unexplained ones first, each with the
 * family's phone and a message button, so nobody hunts for a number.
 */
export function OfficeHome() {
  const { t } = useTranslation();
  const me = useMe();
  const billing = me.person.access.some((a) => a.roleId === STARTER_ROLES.billing.id);
  const billingOnly = billing && !holds(me.person, "viewStudents");
  const keepsRegister = holds(me.person, "keepRegister");
  // A role for only some classes works in those classes (issue 383).
  const inClasses = sectionsHeld(me.person, "viewStudents").length > 0;
  const sendsAlerts = holds(me.person, "sendAlerts");
  const latestAlert = useLatestAlert(sendsAlerts);
  const latest = latestAlert.data;
  // An emergency sent today stays open until the principal sends "All clear".
  const open = latest && latest.template !== "allClear" && latest.sentAt.startsWith(me.today);
  return (
    <Page>
      <PageHeader
        title={t(greetingKey(), { name: firstName(me.person) })}
        description={longDate(me.today)}
        actions={
          sendsAlerts && (
            <Link to="/alerts" className={buttonVariants({ variant: "destructive" })}>
              <messageIcon.urgent data-icon="inline-start" />
              {t("alerts.homeButton")}
            </Link>
          )
        }
      />
      {latestAlert.isLoadingError && (
        <QueryError kind={errorKind(latestAlert.error)} onRetry={latestAlert.refetch} />
      )}
      {open && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive bg-card p-4">
          <statusIcon.destructive className="size-5 shrink-0 text-destructive" aria-hidden />
          <p dir="auto" className="min-w-0 flex-1 large-text:min-w-24">
            {t("alerts.stillOpen", { message: latest.message })}
          </p>
          <Link
            to="/alerts"
            search={{ template: "allClear" }}
            className={buttonVariants({ variant: "outline" })}
          >
            {t("alerts.writeAllClear")}
          </Link>
        </div>
      )}
      {/* The line above already shows the open alert to whoever sends them. */}
      <StaffAlerts except={open ? alertNoticeId(latest.id) : undefined} />
      <OwnChildAway />
      {billingOnly && <BillingNotice tool={me.school.billingTool} />}
      <OfficeNeeds />
      {!keepsRegister && !inClasses ? (
        <SchoolNews className="lg:grid-cols-2" />
      ) : (
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          {keepsRegister ? <Absences /> : <MyClasses />}
          <SchoolNews />
        </div>
      )}
    </Page>
  );
}

/** The classes a limited role covers, each with the first thing its holder can do there. */
function MyClasses() {
  const { t } = useTranslation();
  const me = useMe();
  const sections = useSections();
  return (
    <PageSection title={t("nav.classes")}>
      {!sections.data ? (
        sections.isError ? (
          <QueryError kind={errorKind(sections.error)} onRetry={sections.refetch} />
        ) : (
          <ListSkeleton rows={2} />
        )
      ) : (
        <ul className="flex flex-col divide-y rounded-xl border bg-card">
          {sections.data.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-3 p-3">
              <span className="flex min-w-0 flex-1 flex-col">
                <Link
                  to="/classes/$sectionId"
                  params={{ sectionId: s.id }}
                  className="font-medium hover:underline"
                >
                  {s.courseName}
                </Link>
                <span className="text-sm text-muted-foreground">
                  {gradeName(s.gradeLevel)} · {s.room} · {clock(s.startsAt)}
                </span>
              </span>
              {mayInClass(me.person, s, "takeAttendance") && (
                <Link
                  to="/classes/$sectionId/attendance"
                  params={{ sectionId: s.id }}
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  {t("classes.takeAttendance")}
                  <span className="sr-only">: {s.courseName}</span>
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
    </PageSection>
  );
}

function Absences() {
  const { t } = useTranslation();
  const me = useMe();
  const today = useAbsencesToday();
  const online = useOnline();
  const absences = today.data?.absences ?? [];
  const unexplained = absences.filter((a) => !a.record.reason && a.given.length === 0);
  return (
    <PageSection
      title={t("home.office.absences")}
      actions={
        <ExportRegister from={me.school.gradingPeriods[0]?.startsOn ?? me.today} today={me.today} />
      }
      description={
        absences.length > 0 &&
        t("home.office.absenceSummary", {
          away: t("home.office.away", { count: absences.length }),
          reasonless: t("home.office.reasonless", { count: unexplained.length }),
        })
      }
    >
      {today.isError && <QueryError kind={errorKind(today.error)} onRetry={today.refetch} />}
      {!today.data ? (
        !today.isError && <ListSkeleton rows={4} />
      ) : (
        <RegisterStatus
          {...today.data}
          // Only a current answer may say everyone is here: not a failed, refetching or offline one.
          fresh={online && !today.isError && today.fetchStatus === "idle"}
          loading={today.fetchStatus === "fetching"}
        />
      )}
      {today.data && <NeedsMark students={today.data.needsMark} />}
      {absences.length > 0 && (
        <ul className="flex flex-col divide-y rounded-xl border bg-card">
          {absences.map(({ record, student, guardians, given }) => {
            const contact = guardians.find((g) => g.phone);
            const explained = Boolean(record.reason) || given.length > 0;
            return (
              <li key={record.id} className="flex flex-wrap items-center gap-3 p-3">
                <span className="flex min-w-[min(10rem,100%)] flex-1 flex-col">
                  <span className="font-medium wrap-anywhere">{personName(student)}</span>
                  <span className="text-sm text-muted-foreground">
                    {gradeName(student.gradeLevel ?? 0)}
                  </span>
                  <Reasons record={record} given={given} />
                </span>
                <Badge
                  variant={
                    explained ? "secondary" : record.status === "tardy" ? "warning" : "destructive"
                  }
                >
                  {explained && <statusIcon.info data-icon="inline-start" aria-hidden />}
                  {explained ? t("home.office.explained") : t(`attendance.status.${record.status}`)}
                </Badge>
                {/* On a line of its own, so the name and grade are always whole. */}
                <span className="flex min-w-0 basis-full flex-wrap gap-1">
                  {contact?.phone && (
                    <a
                      href={`tel:${contact.phone}`}
                      className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
                      aria-label={`${t("home.office.call", { name: personName(contact) })}, ${contact.phone}`}
                    >
                      <PhoneIcon />
                      <span className="max-sm:sr-only">{contact.phone}</span>
                    </a>
                  )}
                  <Link
                    to="/inbox"
                    className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
                    aria-label={t("home.office.messageFamily", {
                      name: personName(student),
                    })}
                  >
                    <messageIcon.message />
                  </Link>
                  {explained ? (
                    <CorrectReason record={record} name={personName(student)} />
                  ) : (
                    <ReasonForm record={record} name={personName(student)} />
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {today.data && <AlsoGiven rows={today.data.alsoGiven} />}
    </PageSection>
  );
}

type AbsencesToday = NonNullable<ReturnType<typeof useAbsencesToday>["data"]>;

/** Why a student is away: the office's own reason, and what each parent said, always with who said it. */
function Reasons({ record, given }: Pick<AbsencesToday["alsoGiven"][number], "record" | "given">) {
  const { t } = useTranslation();
  const words = useReasonWords();
  return (
    <span className="flex flex-col text-sm wrap-anywhere">
      {record.reason && (
        <span>
          <span className="text-muted-foreground">{t("home.office.byOffice")}</span>{" "}
          <bdi>{record.reason}</bdi>
        </span>
      )}
      {given.map((g) => (
        <span key={g.by.id}>
          <span className="text-muted-foreground">
            {t("home.office.byParent", { name: personName(g.by), time: time(g.at) })}
          </span>{" "}
          <bdi>{words.shown(g.reason)}</bdi>
        </span>
      ))}
    </span>
  );
}

/** Parents' reasons for students who aren't on the list above: late, or away from one class only. */
function AlsoGiven({ rows }: { rows: AbsencesToday["alsoGiven"] }) {
  const { t } = useTranslation();
  if (rows.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="font-medium">{t("home.office.alsoGiven")}</h3>
      <p className="text-sm text-muted-foreground">{t("home.office.alsoGivenDetail")}</p>
      <ul className="flex flex-col divide-y rounded-xl border bg-card">
        {rows.map(({ record, student, given }) => (
          <li key={student.id} className="flex flex-wrap items-center gap-3 p-3">
            <span className="flex min-w-[min(10rem,100%)] flex-1 flex-col">
              <span className="font-medium wrap-anywhere">{personName(student)}</span>
              <span className="text-sm text-muted-foreground">
                {gradeName(student.gradeLevel ?? 0)}
              </span>
              <Reasons record={record} given={given} />
            </span>
            <Badge variant="secondary">{t(`attendance.status.${record.status}`)}</Badge>
            <CorrectReason record={record} name={personName(student)} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Children only the office may mark: their parent teaches the class (issue 804) or runs the group (815). */
function NeedsMark({ students }: { students: AbsencesToday["needsMark"] }) {
  const { t } = useTranslation();
  const sections = useSections();
  if (students.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="font-medium">{t("home.office.needsMark")}</h3>
      <p className="text-sm text-muted-foreground">{t("home.office.needsMarkDetail")}</p>
      <ul className="flex flex-col divide-y rounded-xl border bg-card">
        {students.map((row) => {
          const { student } = row;
          const place =
            row.kind === "group"
              ? row.name
              : sections.data?.find((s) => s.id === row.sectionId)?.courseName;
          const link = {
            className: buttonVariants({ variant: "outline", size: "sm" }),
            children: (
              <>
                {t("home.office.mark")}
                <span className="sr-only">
                  : {personName(student)}
                  {place && ` · ${place}`}
                </span>
              </>
            ),
          };
          return (
            <li
              key={`${row.kind === "class" ? row.sectionId : row.groupId}:${student.id}`}
              className="flex flex-wrap items-center gap-3 p-3"
            >
              <span className="flex min-w-[min(10rem,100%)] flex-1 flex-col">
                <span className="font-medium wrap-anywhere">{personName(student)}</span>
                <span className="truncate text-sm text-muted-foreground">
                  <bdi>{place}</bdi>
                </span>
              </span>
              {row.kind === "group" ? (
                <Link
                  to="/groups/$groupId/attendance"
                  params={{ groupId: row.groupId }}
                  {...link}
                />
              ) : (
                <Link
                  to="/classes/$sectionId/attendance"
                  params={{ sectionId: row.sectionId }}
                  {...link}
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** What the absence list can't say by itself: whether it is complete. */
function RegisterStatus({
  absences,
  registers: { expected, missing },
  otherAway,
  needsMark,
  fresh,
  loading,
}: AbsencesToday & {
  fresh: boolean;
  loading: boolean;
}) {
  const { t } = useTranslation();
  let status: { icon: "done" | "warning" | "info"; text: string };
  if (expected === 0) {
    if (absences.length > 0) return null;
    status = { icon: "info", text: t("home.office.noClasses") };
  } else if (missing === expected) {
    status = { icon: "warning", text: t("home.office.notTaken") };
  } else if (missing > 0) {
    status = { icon: "warning", text: t("home.office.registersMissing", { count: missing }) };
  } else if (absences.length > 0) {
    return null;
  } else if (otherAway > 0) {
    status = { icon: "warning", text: t("home.office.otherAway", { count: otherAway }) };
  } else if (fresh && !needsMark.some((n) => n.kind === "class")) {
    // A group's register is apart from the daily one, so it doesn't hold this back.
    status = { icon: "done", text: t("home.office.everyoneHere") };
  } else {
    // Offline or failed: the notice or the error above already says so.
    return loading ? <ListSkeleton rows={1} /> : null;
  }
  const Icon = statusIcon[status.icon];
  const color = { done: "", warning: "text-warning", info: "" }[status.icon];
  return (
    <p className="flex items-center gap-2 text-sm text-muted-foreground">
      <Icon className={cn("size-4 shrink-0", color)} aria-hidden />
      {status.text}
    </p>
  );
}

function BillingNotice({ tool }: { tool: { name: string; url: string } | undefined }) {
  const { t } = useTranslation();
  return (
    <Alert>
      <statusIcon.info aria-hidden />
      <AlertTitle>{t("home.billing.title")}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-3 [&_a]:text-foreground [&_a]:no-underline">
        {t("home.billing.detail")}
        {tool && (
          <a
            href={tool.url}
            target="_blank"
            rel="noreferrer"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            {t("home.billing.open", { name: tool.name })}
            <ExternalLinkIcon data-icon="inline-end" aria-hidden />
          </a>
        )}
      </AlertDescription>
    </Alert>
  );
}

function SchoolNews({ className }: { className?: string }) {
  const { t } = useTranslation();
  const me = useMe();
  const announcements = useAnnouncements();
  const events = useEvents(me.today, addDays(me.today, 21));
  return (
    <div className={cn("grid grid-cols-1 content-start gap-8", className)}>
      <PageSection
        title={t("home.announcements")}
        actions={
          (canAnnounce(me.person, { scope: "school" }) || mayPostToStaff(me.person)) && (
            <NewAnnouncementButton />
          )
        }
      >
        {announcements.data ? (
          <AnnouncementList items={announcements.data} today={me.today} />
        ) : announcements.isError ? (
          <QueryError kind={errorKind(announcements.error)} onRetry={announcements.refetch} />
        ) : (
          <ListSkeleton />
        )}
      </PageSection>
      <StaffLinks />
      <PageSection title={t("home.comingUp")}>
        {events.data ? (
          <UpcomingEvents events={events.data} />
        ) : events.isError ? (
          <QueryError kind={errorKind(events.error)} onRetry={events.refetch} />
        ) : (
          <ListSkeleton />
        )}
      </PageSection>
    </div>
  );
}
