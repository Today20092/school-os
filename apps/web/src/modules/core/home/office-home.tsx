import { Link } from "@tanstack/react-router"
import {
  CheckCircle2Icon,
  PhoneIcon,
  MessageSquareIcon,
  SirenIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { Badge } from "@workspace/ui/components/badge"
import { buttonVariants } from "@workspace/ui/components/button"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@workspace/ui/components/empty"
import { Page, PageHeader, PageSection } from "@workspace/ui/components/page"

import { addDays } from "@/lib/dates"
import {
  firstName,
  gradeName,
  greetingKey,
  longDate,
  personName,
} from "@/lib/format"
import { AnnouncementList } from "@/modules/announcements/announcement-list"
import { UpcomingEvents } from "@/modules/calendar/upcoming-events"
import { ListSkeleton } from "@/modules/core/list-skeleton"
import {
  useAbsencesToday,
  useAnnouncements,
  useEvents,
  useLatestAlert,
  useMe,
} from "@/modules/hooks"

/**
 * The office starts the day with absences: unexplained ones first, each with the
 * family's phone and a message button, so nobody hunts for a number.
 */
export function OfficeHome() {
  const { t } = useTranslation()
  const me = useMe()
  const billingOnly = !me.person.permissions.some((p) => p !== "billing")
  const principal = me.person.permissions.includes("principal")
  const latest = useLatestAlert(principal).data
  // An emergency sent today stays open until the principal sends "All clear".
  const open =
    latest &&
    latest.template !== "allClear" &&
    latest.sentAt.startsWith(me.today)
  return (
    <Page>
      <PageHeader
        title={t(greetingKey(), { name: firstName(me.person) })}
        description={longDate(me.today)}
        actions={
          principal && (
            <Link
              to="/alerts"
              className={buttonVariants({ variant: "destructive" })}
            >
              <SirenIcon data-icon="inline-start" />
              {t("alerts.homeButton")}
            </Link>
          )
        }
      />
      {open && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive bg-card p-4">
          <p className="min-w-0 flex-1">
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
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[3fr_2fr]">
        {billingOnly ? <BillingNotice /> : <Absences />}
        <SchoolNews />
      </div>
    </Page>
  )
}

function Absences() {
  const { t } = useTranslation()
  const absences = useAbsencesToday()
  const unexplained = absences.data?.filter((a) => !a.record.reason) ?? []
  return (
    <PageSection
      title={t("home.office.absences")}
      description={
        absences.data &&
        t("home.office.absenceSummary", {
          total: absences.data.length,
          unexplained: unexplained.length,
        })
      }
    >
      {!absences.data ? (
        <ListSkeleton rows={4} />
      ) : absences.data.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <CheckCircle2Icon className="size-4 text-success" aria-hidden />
          {t("home.office.everyoneHere")}
        </p>
      ) : (
        <ul className="flex flex-col divide-y rounded-xl border bg-card">
          {absences.data.map(({ record, student, guardians }) => {
            const contact = guardians.find((g) => g.phone)
            return (
              <li
                key={record.id}
                className="flex flex-wrap items-center gap-3 p-3"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">
                    {personName(student)}
                  </span>
                  <span className="truncate text-sm text-muted-foreground">
                    {gradeName(student.gradeLevel ?? 0)}
                    {record.reason ? ` · ${record.reason}` : ""}
                  </span>
                </span>
                <Badge
                  variant={
                    record.reason
                      ? "secondary"
                      : record.status === "tardy"
                        ? "warning"
                        : "destructive"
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
                    <Link
                      to="/messages"
                      className={buttonVariants({
                        variant: "outline",
                        size: "sm",
                      })}
                      aria-label={t("home.office.messageFamily", {
                        name: personName(student),
                      })}
                    >
                      <MessageSquareIcon />
                    </Link>
                  </span>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </PageSection>
  )
}

function BillingNotice() {
  const { t } = useTranslation()
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyTitle>{t("home.billing.title")}</EmptyTitle>
        <EmptyDescription>{t("home.billing.detail")}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
}

function SchoolNews() {
  const { t } = useTranslation()
  const me = useMe()
  const announcements = useAnnouncements()
  const events = useEvents(me.today, addDays(me.today, 21))
  return (
    <div className="flex flex-col gap-8">
      <PageSection title={t("home.announcements")}>
        {announcements.data ? (
          <AnnouncementList items={announcements.data} today={me.today} />
        ) : (
          <ListSkeleton />
        )}
      </PageSection>
      <PageSection title={t("home.comingUp")}>
        {events.data ? (
          <UpcomingEvents events={events.data} />
        ) : (
          <ListSkeleton />
        )}
      </PageSection>
    </div>
  )
}
