import type { ImportPreview, ImportReport } from "@workspace/contract"
import { createFileRoute } from "@tanstack/react-router"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@workspace/ui/components/alert"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import { Page, PageHeader, PageSection } from "@workspace/ui/components/page"
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@workspace/ui/components/toggle-group"
import { CircleCheckIcon, DownloadIcon, FileUpIcon } from "lucide-react"

import { gradeName } from "@/lib/format"
import { useImportCommit, useImportPreview, useMe } from "@/modules/hooks"

export const Route = createFileRoute("/import")({ component: ImportStudents })

const COLUMNS =
  "student_given_name,student_family_name,grade_level,guardian_given_name,guardian_family_name,guardian_email,guardian_phone"

// Made-up names for trying the import. Never put a real school's file in the repo.
const SAMPLE = [
  COLUMNS,
  "Yusuf,Qasim,4,Hana,Qasim,hana.q@example.com,813-555-0140",
  "Mariam,Qasim,1,Hana,Qasim,HANA.Q@example.com,",
  "Idris,Qasim,9,Tariq,Qasim,tariq.q@example.com,",
  "Zainab,Farouk,K,Amal,Farouk,amal@example.com,(727) 555-0122",
  "Bilal,Nasser,6,Huda,Ibrahim,,727 555 0122",
  "Sami,Darwish,14,Lina,Darwish,lina@example.com,",
  "Noor,Saleh,3,Omar,Saleh,omar.saleh@example,",
].join("\n")

type Decision = "join" | "separate" | "skip" | "add"
const choices: Record<ImportPreview["uncertain"][number]["kind"], Decision[]> =
  {
    sameSurnameNoContact: ["join", "separate"],
    sharedPhoneDifferentSurnames: ["join", "skip"],
    possibleDuplicate: ["add", "skip"],
  }

/** Normalized 10-digit phones back to (813) 555-0101 for reading. */
// Wrapped in a left-to-right isolate (LRI…PDI) so a phone keeps its order inside Arabic text.
const showContact = (v: string) =>
  "\u2066" +
  (/^\d{10}$/.test(v)
    ? `(${v.slice(0, 3)}) ${v.slice(3, 6)}-${v.slice(6)}`
    : v) +
  "\u2069"

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }))
  const a = Object.assign(document.createElement("a"), {
    href: url,
    download: name,
  })
  a.click()
  URL.revokeObjectURL(url)
}

/**
 * Bringing a school's students and families in from a spreadsheet (#22).
 * Choose a file, review what will happen, import. Children who share a guardian
 * email or phone become one family; anything uncertain waits for a person.
 */
function ImportStudents() {
  const { t } = useTranslation()
  const me = useMe()
  const preview = useImportPreview()
  const commit = useImportCommit()
  const [csv, setCsv] = useState("")
  const [decisions, setDecisions] = useState<Record<string, Decision>>({})

  const allowed =
    me.person.role === "admin" &&
    me.person.permissions.some((x) => x === "principal" || x === "office")
  if (!allowed)
    return (
      <Page width="narrow">
        <PageHeader title={t("import.title")} />
        <p className="text-muted-foreground">{t("import.notAllowed")}</p>
      </Page>
    )

  const start = (text: string) => {
    setCsv(text)
    setDecisions({})
    commit.reset()
    preview.mutate({ csv: text })
  }
  const reset = () => {
    setCsv("")
    preview.reset()
    commit.reset()
  }

  return (
    <Page width="narrow">
      <PageHeader
        title={t("import.title")}
        description={t("import.description")}
      />
      {commit.data ? (
        <Done report={commit.data} onAgain={reset} />
      ) : preview.data && csv ? (
        <Review
          data={preview.data}
          decisions={decisions}
          onDecide={(id, d) => setDecisions((all) => ({ ...all, [id]: d }))}
          onBack={reset}
          onImport={() => commit.mutate({ csv, decisions })}
          importing={commit.isPending}
          failed={commit.isError}
        />
      ) : (
        <PageSection title={t("import.chooseTitle")}>
          <p className="text-sm text-muted-foreground">
            {t("import.chooseHelp")}
          </p>
          <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed bg-card p-8 text-center focus-within:ring-3 focus-within:ring-ring/50">
            <FileUpIcon className="size-6 text-muted-foreground" aria-hidden />
            <span className="font-medium">{t("import.chooseFile")}</span>
            <span className="text-sm text-muted-foreground">
              {t("import.fileHint")}
            </span>
            <input
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              onChange={async (e) => {
                const file = e.target.files?.[0]
                if (file) start(await file.text())
                e.target.value = ""
              }}
            />
          </label>
          {preview.isPending && <p role="status">{t("import.reading")}</p>}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={() => download("students-template.csv", COLUMNS + "\n")}
            >
              <DownloadIcon data-icon="inline-start" />
              {t("import.template")}
            </Button>
            <Button variant="ghost" onClick={() => start(SAMPLE)}>
              {t("import.trySample")}
            </Button>
          </div>
        </PageSection>
      )}
    </Page>
  )
}

function Review({
  data,
  decisions,
  onDecide,
  onBack,
  onImport,
  importing,
  failed,
}: {
  data: ImportPreview
  decisions: Record<string, Decision>
  onDecide: (id: string, d: Decision) => void
  onBack: () => void
  onImport: () => void
  importing: boolean
  failed: boolean
}) {
  const { t } = useTranslation()
  const errors = data.problems.filter((p) => p.level === "error")
  const warnings = data.problems.filter((p) => p.level === "warning")
  const left = data.uncertain.filter((u) => !decisions[u.id]).length
  const row = (line: number) => data.rows.find((r) => r.line === line)
  const who = (line: number) => {
    const r = row(line)
    return r ? `${r.student.givenName} ${r.student.familyName}` : ""
  }
  const fileError = errors.find((e) => e.line === 1)

  if (fileError)
    return (
      <Alert variant="destructive">
        <AlertTitle>{t("import.cantRead")}</AlertTitle>
        <AlertDescription>
          {t(`import.problem.${fileError.code}`, { detail: fileError.detail })}
          <div className="mt-3">
            <Button variant="outline" onClick={onBack}>
              {t("import.chooseAnother")}
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    )

  return (
    <div className="flex flex-col gap-8">
      <p className="text-lg">
        {t("import.summary", { count: data.rows.length })}{" "}
        {t("import.summaryFamilies", { count: data.families.length })}
      </p>

      {data.uncertain.length > 0 && (
        <PageSection
          title={t("import.decideTitle")}
          description={t("import.decideHelp")}
        >
          <ul className="flex flex-col gap-3">
            {data.uncertain.map((u) => (
              <li
                key={u.id}
                className="flex flex-col gap-3 rounded-xl border bg-card p-4"
              >
                <p className="font-medium">
                  {t(`import.uncertain.${u.kind}`, {
                    detail:
                      u.kind === "possibleDuplicate"
                        ? who(u.lines[0]!)
                        : showContact(u.detail),
                  })}
                </p>
                <p className="text-sm text-muted-foreground">
                  {u.lines
                    .map((l) => t("import.lineWho", { line: l, name: who(l) }))
                    .join(" · ")}
                </p>
                <ToggleGroup
                  aria-label={t("import.decision")}
                  value={decisions[u.id] ? [decisions[u.id]!] : []}
                  onValueChange={(v: string[]) =>
                    v[0] && onDecide(u.id, v[0] as Decision)
                  }
                  variant="outline"
                >
                  {choices[u.kind].map((c) => (
                    <ToggleGroupItem key={c} value={c}>
                      {t(`import.choice.${c}`)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </li>
            ))}
          </ul>
        </PageSection>
      )}

      {errors.length > 0 && (
        <PageSection
          title={t("import.errorsTitle", { count: errors.length })}
          description={t("import.errorsHelp")}
        >
          <ProblemList problems={errors} />
        </PageSection>
      )}

      {warnings.length > 0 && (
        <PageSection
          title={t("import.warningsTitle", { count: warnings.length })}
          description={t("import.warningsHelp")}
        >
          <ProblemList problems={warnings} />
        </PageSection>
      )}

      <PageSection title={t("import.familiesTitle")}>
        <ul className="flex flex-col divide-y rounded-xl border bg-card">
          {data.families.map((f) => {
            const rows = f.rowLines.map(row).filter((r) => r !== undefined)
            const guardians = [
              ...new Set(
                rows.map((r) =>
                  `${r.guardian.givenName} ${r.guardian.familyName}`.trim()
                )
              ),
            ]
            return (
              <li key={f.key} className="flex flex-col gap-1 p-3">
                <span className="font-medium">
                  {rows
                    .map(
                      (r) =>
                        `${r.student.givenName} (${gradeName(r.student.gradeLevel)})`
                    )
                    .join(", ")}
                </span>
                <span className="text-sm text-muted-foreground">
                  {guardians.filter(Boolean).join(", ") ||
                    t("import.noGuardian")}
                  {f.matchedBy.length > 0 &&
                    ` · ${t("import.matchedBy", { contact: f.matchedBy.map(showContact).join(", ") })}`}
                </span>
              </li>
            )
          })}
        </ul>
      </PageSection>

      <div className="sticky bottom-0 flex flex-col gap-3 border-t bg-background py-4">
        <p className="text-sm text-muted-foreground">
          {t("import.noMessages")}
        </p>
        {failed && (
          <p role="alert" className="text-sm text-destructive">
            {t("import.failed")}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            onClick={onImport}
            disabled={left > 0 || importing || data.rows.length === 0}
          >
            {importing
              ? t("import.importing")
              : t("import.importButton", { count: data.rows.length })}
          </Button>
          <Button variant="ghost" onClick={onBack}>
            {t("import.chooseAnother")}
          </Button>
          {left > 0 && (
            <span role="status" className="text-sm">
              {t("import.left", { count: left })}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

function ProblemList({ problems }: { problems: ImportPreview["problems"] }) {
  const { t } = useTranslation()
  return (
    <ul className="flex flex-col divide-y rounded-xl border bg-card">
      {problems.map((p, i) => (
        <li key={i} className="flex gap-3 p-3">
          <Badge
            variant={p.level === "error" ? "destructive" : "warning"}
            className="shrink-0"
          >
            {t("import.line", { line: p.line })}
          </Badge>
          <span>{t(`import.problem.${p.code}`, { detail: p.detail })}</span>
        </li>
      ))}
    </ul>
  )
}

function Done({
  report,
  onAgain,
}: {
  report: ImportReport
  onAgain: () => void
}) {
  const { t } = useTranslation()
  return (
    <div
      className="flex flex-col gap-4 rounded-xl border bg-card p-6"
      role="status"
    >
      <h2 className="flex items-center gap-2 font-heading text-lg font-semibold">
        <CircleCheckIcon className="size-5 text-success" aria-hidden />
        {t("import.doneTitle")}
      </h2>
      <ul className="flex flex-col gap-1">
        <li>{t("import.doneStudents", { count: report.studentsAdded })}</li>
        <li>{t("import.doneGuardians", { count: report.guardiansAdded })}</li>
        <li>{t("import.doneFamilies", { count: report.familiesAdded })}</li>
        {report.rowsSkipped.length > 0 && (
          <li>
            {t("import.doneSkipped", {
              count: report.rowsSkipped.length,
              lines: report.rowsSkipped.join(", "),
            })}
          </li>
        )}
      </ul>
      <p className="text-sm text-muted-foreground">{t("import.doneNext")}</p>
      <div>
        <Button variant="outline" onClick={onAgain}>
          {t("import.another")}
        </Button>
      </div>
    </div>
  )
}
