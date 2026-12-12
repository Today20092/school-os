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
  firstName,
  gradeName,
  greetingKey,
  longDate,
  personName,
} from "@school-os/ui/lib/format";
import { canAnnounce, errorKind, holds } from "@school-os/contract";
import { ExportRegister, ReasonForm } from "@school-os/module-attendance";
import { AnnouncementList } from "../widgets/announcement-list.tsx";
import { NewAnnouncementButton } from "../widgets/announcement-form.tsx";
import { UpcomingEvents } from "../widgets/upcoming-events.tsx";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { QueryError } from "@school-os/ui/components/query-error";
import { useAbsencesToday, useAnnouncements, useEvents, useLatestAlert, useMe } from "../hooks.ts";

/**
 * The office starts the day with absences: unexplained ones first, each with the
 * family's phone and a message button, so nobody hunts for a number.
 */
export function OfficeHome() {
  const { t } = useTranslation();
  const me = useMe();
  const billingOnly = !holds(me.person, "viewStudents");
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
          <p dir="auto" className="min-w-0 flex-1">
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
      {billingOnly ? (
        <>
          <BillingNotice tool={me.school.billingTool} />
          <SchoolNews className="lg:grid-cols-2" />
        </>
      ) : (
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Absences />
          <SchoolNews />
        </div>
      )}
    </Page>
  );
}

function Absences() {
  const { t } = useTranslation();
  const me = useMe();
  const absences = useAbsencesToday();
  const unexplained = absences.data?.filter((a) => !a.record.reason) ?? [];
  return (
    <PageSection
      title={t("home.office.absences")}
      actions={
        <ExportRegister from={me.school.gradingPeriods[0]?.startsOn ?? me.today} today={me.today} />
      }
      description={
        absences.data &&
        t("home.office.absenceSummary", {
          away: t("home.office.away", { count: absences.data.length }),
          reasonless: t("home.office.reasonless", { count: unexplained.length }),
        })
      }
    >
      {!absences.data ? (
        absences.isError ? (
          <QueryError kind={errorKind(absences.error)} onRetry={absences.refetch} />
        ) : (
          <ListSkeleton rows={4} />
        )
      ) : absences.data.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <statusIcon.success className="size-4 text-success" aria-hidden />
          {t("home.office.everyoneHere")}
        </p>
      ) : (
        <ul className="flex flex-col divide-y rounded-xl border bg-card">
          {absences.data.map(({ record, student, guardians }) => {
            const contact = guardians.find((g) => g.phone);
            return (
              <li key={record.id} className="flex flex-wrap items-center gap-3 p-3">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">{personName(student)}</span>
                  <span className="truncate text-sm text-muted-foreground">
                    {gradeName(student.gradeLevel ?? 0)}
                    {record.reason ? ` · ${record.reason}` : ""}
                  </span>
                </span>
                <Badge
                  variant={
                    record.reason ? "info" : record.status === "tardy" ? "warning" : "destructive"
                  }
                >
                  {record.reason
                    ? t("home.office.explained")
                    : t(`attendance.status.${record.status}`)}
                </Badge>
                {!record.reason && (
                  <span className="flex gap-1">
                    {contact?.phone && (
                      <a
                        href={`tel:${contact.phone}`}
                        className={buttonVariants({
                          variant: "outline",
                          size: "sm",
                        })}
                        aria-label={t("home.office.call", {
                          name: personName(contact),
                        })}
                      >
                        <PhoneIcon />
                        <span className="max-sm:sr-only">{contact.phone}</span>
                      </a>
                    )}
                    <ReasonForm record={record} name={personName(student)} />
                    <Link
                      to="/inbox"
                      className={buttonVariants({
                        variant: "outline",
                        size: "sm",
                      })}
                      aria-label={t("home.office.messageFamily", {
                        name: personName(student),
                      })}
                    >
                      <messageIcon.message />
                    </Link>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </PageSection>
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
        actions={canAnnounce(me.person, { scope: "school" }) && <NewAnnouncementButton />}
      >
        {announcements.data ? (
          <AnnouncementList items={announcements.data} today={me.today} />
        ) : announcements.isError ? (
          <QueryError kind={errorKind(announcements.error)} onRetry={announcements.refetch} />
        ) : (
          <ListSkeleton />
        )}
      </PageSection>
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
