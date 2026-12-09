import { createFileRoute } from "@tanstack/react-router"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@workspace/ui/components/button"
import { Page, PageHeader, PageSection } from "@workspace/ui/components/page"
import { DownloadIcon } from "lucide-react"

import { zip } from "@/lib/zip"
import { useMe, useOneRosterExport } from "@/modules/hooks"

export const Route = createFileRoute("/exports")({ component: Exports })

/**
 * Data that leaves the school for its learning tools (#35). One OneRoster file
 * set keeps Clever, ClassLink and the tools behind them up to date. For now a
 * download; the nightly SFTP push needs the real server.
 */
function Exports() {
  const { t } = useTranslation()
  const me = useMe()
  const exp = useOneRosterExport()
  const [email, setEmail] = useState(true)
  const [parents, setParents] = useState(false)

  if (!(
    me.person.role === "admin" && me.person.permissions.includes("principal")
  ))
    return (
      <Page width="narrow">
        <PageHeader title={t("exports.title")} />
        <p className="text-muted-foreground">{t("exports.notAllowed")}</p>
      </Page>
    )

  const download = () =>
    exp.mutate(
      { email, parents },
      {
        onSuccess: (files) => {
          const url = URL.createObjectURL(zip(files))
          Object.assign(document.createElement("a"), {
            href: url,
            download: `oneroster-${me.today}.zip`,
          }).click()
          URL.revokeObjectURL(url)
        },
      }
    )

  const rows = (text: string) => text.trimEnd().split("\r\n").length - 1

  return (
    <Page width="narrow">
      <PageHeader
        title={t("exports.title")}
        description={t("exports.description")}
      />
      <PageSection
        title={t("exports.oneRoster")}
        description={t("exports.oneRosterHelp")}
      >
        <fieldset className="flex flex-col gap-3 rounded-xl border bg-card p-4">
          <legend className="sr-only">{t("exports.include")}</legend>
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              className="mt-1 size-4 accent-primary"
              checked={email}
              onChange={(e) => setEmail(e.target.checked)}
            />
            <span>
              <span className="font-medium">{t("exports.email")}</span>
              <span className="block text-sm text-muted-foreground">
                {t("exports.emailHelp")}
              </span>
            </span>
          </label>
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              className="mt-1 size-4 accent-primary"
              checked={parents}
              onChange={(e) => setParents(e.target.checked)}
            />
            <span>
              <span className="font-medium">{t("exports.parents")}</span>
              <span className="block text-sm text-muted-foreground">
                {t("exports.parentsHelp")}
              </span>
            </span>
          </label>
        </fieldset>
        <p className="text-sm text-muted-foreground">{t("exports.never")}</p>
        <div>
          <Button onClick={download} disabled={exp.isPending}>
            <DownloadIcon data-icon="inline-start" />
            {t("exports.download")}
          </Button>
        </div>
        {exp.isError && (
          <p role="alert" className="text-sm text-destructive">
            {t("exports.failed")}
          </p>
        )}
        {exp.data && (
          <ul
            className="flex flex-col divide-y rounded-xl border bg-card text-sm"
            aria-label={t("exports.inFile")}
          >
            {Object.entries(exp.data)
              .filter(([name]) => name !== "manifest.csv")
              .map(([name, text]) => (
                <li key={name} className="flex justify-between gap-3 p-3">
                  <span className="font-mono">{name}</span>
                  <span className="tabular-nums">
                    {t("exports.rows", { count: rows(text) })}
                  </span>
                </li>
              ))}
          </ul>
        )}
        <p className="text-sm text-muted-foreground">{t("exports.later")}</p>
      </PageSection>
    </Page>
  )
}
