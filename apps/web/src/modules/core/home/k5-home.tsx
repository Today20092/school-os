import {
  BookOpenIcon,
  CalculatorIcon,
  LanguagesIcon,
  MoonStarIcon,
  PencilIcon,
  SparklesIcon,
  type LucideIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { Page, PageHeader, PageSection } from "@workspace/ui/components/page"

import { firstName, relativeDay } from "@/lib/format"
import { ListSkeleton } from "@/modules/core/list-skeleton"
import { useAnnouncements, useMe, useTodo } from "@/modules/hooks"

const subjectIcon: Record<string, LucideIcon> = {
  english: BookOpenIcon,
  math: CalculatorIcon,
  arabic: LanguagesIcon,
  islamic: MoonStarIcon,
  quran: SparklesIcon,
}

/**
 * Kindergarten to 5th grade: few words, big touch targets, an icon for each
 * subject, and only today's and tomorrow's work. Parents see the details.
 */
export function K5Home() {
  const { t } = useTranslation()
  const me = useMe()
  const todo = useTodo(me.person.id)
  const announcements = useAnnouncements(me.person.id)
  const soon = (todo.data ?? []).filter((x) => x.state !== "done").slice(0, 4)
  const fromTeacher = announcements.data?.find(
    (a) => a.audience.scope !== "school"
  )

  return (
    <Page width="narrow">
      <PageHeader title={t("home.k5.hello", { name: firstName(me.person) })} />
      <PageSection title={t("home.k5.work")}>
        {!todo.data ? (
          <ListSkeleton rows={2} />
        ) : soon.length === 0 ? (
          <p className="rounded-2xl border bg-card p-6 text-center text-lg">
            {t("home.k5.nothing")}
          </p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {soon.map((item) => {
              const Icon = subjectIcon[item.section.subject] ?? PencilIcon
              return (
                <li
                  key={item.lineItem.id}
                  className="flex items-center gap-4 rounded-2xl border bg-card p-5"
                >
                  <span className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
                    <Icon className="size-7" aria-hidden />
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <span className="text-lg font-semibold">
                      {item.lineItem.title}
                    </span>
                    <span className="text-muted-foreground">
                      {item.state === "upcoming"
                        ? relativeDay(item.lineItem.dueAt, me.today)
                        : t(`todo.state.${item.state}`)}
                    </span>
                  </span>
                </li>
              )
            })}
          </ul>
        )}
      </PageSection>
      {fromTeacher && (
        <PageSection title={t("home.k5.fromTeacher")}>
          <div className="rounded-2xl border bg-card p-5">
            <p dir="auto" className="text-lg font-semibold">
              {fromTeacher.title}
            </p>
            <p dir="auto" className="text-muted-foreground">
              {fromTeacher.body}
            </p>
          </div>
        </PageSection>
      )}
    </Page>
  )
}
