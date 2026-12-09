import { createFileRoute, Link } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { buttonVariants } from "@workspace/ui/components/button"
import { Page, PageHeader } from "@workspace/ui/components/page"

import { clock, gradeName } from "@/lib/format"
import { ListSkeleton } from "@/modules/core/list-skeleton"
import { useSections } from "@/modules/hooks"

export const Route = createFileRoute("/classes/")({ component: Classes })

/** A teacher's classes, each with its gradebook, attendance and overview one tap away. */
function Classes() {
  const { t } = useTranslation()
  const sections = useSections()
  return (
    <Page>
      <PageHeader title={t("classes.title")} />
      {!sections.data ? (
        <ListSkeleton rows={5} />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {sections.data.map((s) => (
            <li
              key={s.id}
              className="flex flex-col gap-3 rounded-xl border bg-card p-4"
            >
              <div className="flex flex-col">
                <Link
                  to="/classes/$sectionId"
                  params={{ sectionId: s.id }}
                  className="font-heading text-lg font-semibold hover:underline"
                >
                  {s.courseName}
                </Link>
                <span className="text-sm text-muted-foreground">
                  {gradeName(s.gradeLevel)} · {s.room} · {clock(s.startsAt)} ·{" "}
                  {t("home.teacher.students", { count: s.studentIds.length })}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <Link
                  to="/classes/$sectionId"
                  params={{ sectionId: s.id }}
                  className={buttonVariants({ size: "sm" })}
                >
                  {t("classes.gradebook")}
                </Link>
                <Link
                  to="/classes/$sectionId/attendance"
                  params={{ sectionId: s.id }}
                  className={buttonVariants({ size: "sm", variant: "outline" })}
                >
                  {t("classes.attendance")}
                </Link>
                <Link
                  to="/classes/$sectionId/glance"
                  params={{ sectionId: s.id }}
                  className={buttonVariants({ size: "sm", variant: "outline" })}
                >
                  {t("classes.glance")}
                </Link>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Page>
  )
}
