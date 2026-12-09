import { createFileRoute, Link } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { buttonVariants } from "@workspace/ui/components/button"
import { Page, PageHeader } from "@workspace/ui/components/page"

import { ListSkeleton } from "@/modules/core/list-skeleton"
import { GradebookGrid } from "@/modules/gradebook/gradebook-grid"
import { useMe, useSectionGradebook } from "@/modules/hooks"

export const Route = createFileRoute("/classes/$sectionId/")({
  component: Gradebook,
})

function Gradebook() {
  const { t } = useTranslation()
  const { sectionId } = Route.useParams()
  const me = useMe()
  const book = useSectionGradebook(sectionId)
  return (
    <Page width="wide">
      <PageHeader
        title={book.data?.section.courseName ?? t("classes.gradebook")}
        description={t("gradebook.howTo")}
        actions={
          <Link
            to="/classes/$sectionId/glance"
            params={{ sectionId }}
            className={buttonVariants({ variant: "outline" })}
          >
            {t("classes.glance")}
          </Link>
        }
      />
      {book.data ? (
        <GradebookGrid book={book.data} today={me.today} />
      ) : (
        <ListSkeleton rows={8} />
      )}
    </Page>
  )
}
