import { createFileRoute, Link } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { Badge } from "@workspace/ui/components/badge"
import { buttonVariants } from "@workspace/ui/components/button"
import { Page, PageHeader, PageSection } from "@workspace/ui/components/page"

import { percent, personName } from "@/lib/format"
import { ListSkeleton } from "@/modules/core/list-skeleton"
import { DistributionChart } from "@/modules/gradebook/charts"
import { useClassGlance } from "@/modules/hooks"

export const Route = createFileRoute("/classes/$sectionId/glance")({
  component: ClassAtAGlance,
})

/**
 * "Class at a glance": who is falling behind comes first because it is the one
 * thing a teacher acts on; the grade spread and hardest work explain why.
 */
function ClassAtAGlance() {
  const { t } = useTranslation()
  const { sectionId } = Route.useParams()
  const glance = useClassGlance(sectionId)
  const data = glance.data
  return (
    <Page>
      <PageHeader
        title={t("glance.title", { course: data?.section.courseName ?? "" })}
        actions={
          <Link
            to="/classes/$sectionId"
            params={{ sectionId }}
            className={buttonVariants({ variant: "outline" })}
          >
            {t("classes.gradebook")}
          </Link>
        }
      />
      {!data ? (
        <ListSkeleton rows={6} />
      ) : (
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
          <PageSection
            title={t("glance.behind")}
            description={t("glance.behindDetail")}
          >
            {data.struggling.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("glance.nobodyBehind")}
              </p>
            ) : (
              <ul className="flex flex-col divide-y rounded-xl border bg-card">
                {data.struggling.map(({ student, percent: p, missing }) => (
                  <li key={student.id} className="flex items-center gap-3 p-3">
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {personName(student)}
                    </span>
                    <span className="text-muted-foreground tabular-nums">
                      {p === null ? t("grades.noneYet") : percent(p)}
                    </span>
                    {missing > 0 && (
                      <Badge variant="destructive">
                        {t("grades.missing", { count: missing })}
                      </Badge>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </PageSection>
          <PageSection title={t("glance.spread")}>
            <DistributionChart
              rows={data.distribution}
              label={t("glance.spreadLabel")}
            />
            <p className="text-sm text-muted-foreground">
              {data.distribution
                .map((d) => `${d.letter}: ${d.count}`)
                .join(" · ")}
            </p>
          </PageSection>
          <PageSection
            title={t("glance.hardest")}
            description={t("glance.hardestDetail")}
          >
            <ul className="flex flex-col divide-y rounded-xl border bg-card">
              {data.hardest.map(({ lineItem, averagePercent }) => (
                <li key={lineItem.id} className="flex items-center gap-3 p-3">
                  <span className="min-w-0 flex-1 truncate">
                    {lineItem.title}
                  </span>
                  <span className="font-medium tabular-nums">
                    {t("glance.average", { value: averagePercent })}
                  </span>
                </li>
              ))}
            </ul>
          </PageSection>
          <PageSection title={t("glance.missing")}>
            {data.missingByItem.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("glance.noMissing")}
              </p>
            ) : (
              <ul className="flex flex-col divide-y rounded-xl border bg-card">
                {data.missingByItem.slice(0, 5).map(({ lineItem, missing }) => (
                  <li key={lineItem.id} className="flex items-center gap-3 p-3">
                    <span className="min-w-0 flex-1 truncate">
                      {lineItem.title}
                    </span>
                    <Badge variant="destructive">
                      {t("grades.missing", { count: missing })}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </PageSection>
        </div>
      )}
    </Page>
  )
}
