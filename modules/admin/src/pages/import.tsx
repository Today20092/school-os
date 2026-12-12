import type { Decision, ImportPreview, ImportReport } from "@school-os/contract";
import {
  errorKind,
  hasRole,
  holds,
  IMPORT_COLUMNS,
  IMPORT_OPTIONAL_COLUMNS,
} from "@school-os/contract";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Alert, AlertDescription, AlertTitle } from "@school-os/ui/components/alert";
import { Badge } from "@school-os/ui/components/badge";
import { Button } from "@school-os/ui/components/button";
import { Page, PageHeader, PageSection } from "@school-os/ui/components/page";
import { QueryError } from "@school-os/ui/components/query-error";
import { ToggleGroup, ToggleGroupItem } from "@school-os/ui/components/toggle-group";
import { useDraft } from "@school-os/ui/lib/drafts";
import { statusIcon } from "@school-os/ui/lib/icons";
import { DownloadIcon } from "lucide-react";

import { useFormat } from "../format.ts";
import { ColumnMapping, guessMapping, type Mapping } from "./column-mapping.tsx";
import { download, FileChooser, headersOf, PlanTable, skippedCsv } from "./import-files.tsx";
import { ClassroomImport } from "./import-classroom.tsx";
import { RecordsImport } from "./import-records.tsx";
import { fingerprint, restoreDecisions, savedReview } from "./review-memory.ts";
import { useImportCommit, useImportPreview, useMe } from "../hooks.ts";

const COLUMNS = [...IMPORT_OPTIONAL_COLUMNS, ...IMPORT_COLUMNS].join(",");
const FIELDS = [
  ...IMPORT_COLUMNS.map((name) => ({ name, required: true })),
  ...IMPORT_OPTIONAL_COLUMNS.map((name) => ({ name, required: false })),
];

// Made-up names for trying the import. Never put a real school's file in the repo.
const SAMPLE = [
  COLUMNS,
  "S-101,Yusuf,Qasim,4,Hana,Qasim,hana.q@example.com,813-555-0140",
  "S-102,Mariam,Qasim,1,Hana,Qasim,HANA.Q@example.com,",
  "S-103,Idris,Qasim,9,Tariq,Qasim,tariq.q@example.com,",
  "S-104,Zainab,Farouk,K,Amal,Farouk,amal@example.com,(727) 555-0122",
  "S-105,Bilal,Nasser,6,Huda,Ibrahim,,727 555 0122",
  "S-106,Sami,Darwish,14,Lina,Darwish,lina@example.com,",
  "S-107,Noor,Saleh,3,Omar,Saleh,omar.saleh@example,",
].join("\n");

type Change = ImportPreview["changes"][number];
type Kind = "students" | "staff" | "sections" | "enrolment" | "grades" | "classroom";

const choices: Record<ImportPreview["uncertain"][number]["kind"], Decision[]> = {
  sameSurnameNoContact: ["join", "separate"],
  sharedPhoneDifferentSurnames: ["join", "skip"],
  possibleDuplicate: ["same", "add", "skip"],
  guardianOtherChildren: ["add", "skip"],
};

/** Normalized 10-digit phones back to (813) 555-0101 for reading. */
// Wrapped in a left-to-right isolate (LRI…PDI) so a phone keeps its order inside Arabic text.
const showContact = (v: string) =>
  "\u2066" +
  (/^\d{10}$/.test(v) ? `(${v.slice(0, 3)}) ${v.slice(3, 6)}-${v.slice(6)}` : v) +
  "\u2069";

/**
 * Bringing a school's records in from spreadsheets (#22): students and families, staff, classes,
 * class lists and grades. Office imports all but grades; only the principal imports grades.
 */
export function ImportPage({ section }: { section?: string | undefined } = {}) {
  const { t } = useTranslation();
  const me = useMe();
  // A class's gradebook links here with its section, to import that class from Google Classroom.
  const people = holds(me.person, "managePeople");
  const grades = holds(me.person, "importGrades");
  const [kind, setKind] = useState<Kind>(section && grades ? "classroom" : "students");
  // A teacher imports only their own Google Classroom class (owner, 2026-12-10).
  if (!people && hasRole(me.person, "teacher"))
    return (
      <Page width="narrow">
        <PageHeader
          title={t("import.classroom.title")}
          description={t("import.classroom.description")}
        />
        <ClassroomImport initialSection={section} />
      </Page>
    );
  if (!people)
    return (
      <Page width="narrow">
        <PageHeader title={t("import.title")} />
        <p className="text-muted-foreground">{t("import.notAllowed")}</p>
      </Page>
    );
  const kinds: Kind[] = [
    "students",
    "staff",
    "sections",
    "enrolment",
    ...(grades ? ["grades" as const, "classroom" as const] : []),
  ];
  return (
    <Page width="narrow">
      <PageHeader title={t("import.title")} description={t("import.description")} />
      <ToggleGroup
        aria-label={t("import.kindLabel")}
        value={[kind]}
        onValueChange={(v: string[]) => {
          const next = kinds.find((k) => k === v[0]);
          if (next) setKind(next);
        }}
        variant="outline"
        className="flex-wrap"
      >
        {kinds.map((k) => (
          <ToggleGroupItem key={k} value={k}>
            {t(`import.kind.${k}`)}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {kind === "students" ? (
        <StudentsImport />
      ) : kind === "classroom" ? (
        <ClassroomImport initialSection={section} />
      ) : (
        <RecordsImport key={kind} kind={kind} />
      )}
    </Page>
  );
}

/**
 * Students and families (#22). Choose a file, review what will happen, import. Children who share a
 * guardian email or phone become one family; anything uncertain waits for a person.
 */
function StudentsImport() {
  const { t } = useTranslation();
  const preview = useImportPreview();
  // A second preview, with the decisions: what the import will create, update and skip.
  const plan = useImportPreview();
  const commit = useImportCommit();
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState<string>();
  const [mapping, setMapping] = useState<Mapping>({});
  // A file whose columns aren't all found by name waits here for the user to match them.
  const [toMap, setToMap] = useState<{
    text: string;
    name: string;
    headers: string[];
    guess: Mapping;
  }>();
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  // The choices so far, kept on the device so an interrupted import can be resumed (#22).
  const [saved, setSaved, forgetSaved] = useDraft("import-review");
  const [file, setFile] = useState("");
  const [resumed, setResumed] = useState(0);

  const start = (text: string, name?: string, columns: Mapping = {}) => {
    setToMap(undefined);
    setCsv(text);
    setFileName(name);
    setMapping(columns);
    setDecisions({});
    setResumed(0);
    commit.reset();
    plan.reset();
    preview.mutate(
      { csv: text, mapping: columns },
      {
        onSuccess: async (data) => {
          const key = await fingerprint(text, columns);
          const back = restoreDecisions(
            saved,
            key,
            data.uncertain.map((u) => u.id),
          );
          setFile(key);
          setResumed(Object.keys(back).length);
          setDecisions((all) => ({ ...back, ...all }));
        },
      },
    );
  };
  const choose = (text: string, name: string) => {
    const headers = headersOf(text);
    const { mapping: guess, complete } = guessMapping("students", FIELDS, headers);
    if (complete) start(text, name, guess);
    else setToMap({ text, name, headers, guess });
  };
  const reset = () => {
    setToMap(undefined);
    setCsv("");
    preview.reset();
    plan.reset();
    commit.reset();
  };

  return (
    <>
      {commit.data ? (
        <Done report={commit.data} csv={csv} fileName={fileName} onAgain={reset} />
      ) : toMap ? (
        <ColumnMapping
          kind="students"
          fields={FIELDS}
          headers={toMap.headers}
          initial={toMap.guess}
          onDone={(columns) => start(toMap.text, toMap.name, columns)}
          onBack={reset}
        />
      ) : preview.data && csv ? (
        <Review
          data={preview.data}
          decisions={decisions}
          resumed={resumed}
          onDecide={(id, d) => {
            const next = { ...decisions, [id]: d };
            setDecisions(next);
            if (file) setSaved(savedReview(file, next));
            plan.reset();
          }}
          onBack={reset}
          onCheck={() => plan.mutate({ csv, decisions, mapping })}
          checking={plan.isPending}
          checkFailed={plan.isError}
          changes={plan.data?.changes}
          onImport={() =>
            commit.mutate(
              { csv, decisions, mapping, ...(fileName ? { fileName } : {}) },
              { onSuccess: forgetSaved },
            )
          }
          importing={commit.isPending}
          failed={commit.isError}
        />
      ) : (
        <PageSection title={t("import.chooseTitle")}>
          <p className="text-sm text-muted-foreground">{t("import.chooseHelp")}</p>
          <FileChooser hint={t("import.fileHint")} onFile={choose} />
          {preview.isPending && <output className="block">{t("import.reading")}</output>}
          {preview.isError && (
            <QueryError
              kind={errorKind(preview.error)}
              onRetry={() => preview.mutate({ csv, mapping })}
            />
          )}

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
    </>
  );
}

function Review({
  data,
  decisions,
  resumed,
  onDecide,
  onBack,
  onCheck,
  checking,
  checkFailed,
  changes,
  onImport,
  importing,
  failed,
}: {
  data: ImportPreview;
  decisions: Record<string, Decision>;
  resumed: number;
  onDecide: (id: string, d: Decision) => void;
  onBack: () => void;
  onCheck: () => void;
  checking: boolean;
  checkFailed: boolean;
  changes: Change[] | undefined;
  onImport: () => void;
  importing: boolean;
  failed: boolean;
}) {
  const { t } = useTranslation();
  const { gradeName } = useFormat();
  const errors = data.problems.filter((p) => p.level === "error");
  const warnings = data.problems.filter((p) => p.level === "warning");
  const left = data.uncertain.filter((u) => !decisions[u.id]).length;
  const row = (line: number) => data.rows.find((r) => r.line === line);
  const who = (line: number) => {
    const r = row(line);
    return r ? `${r.student.givenName} ${r.student.familyName}` : "";
  };
  const fileError = errors.find((e) => e.line === 1);

  if (fileError)
    return (
      <Alert variant="destructive">
        <statusIcon.destructive aria-hidden />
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
    );

  return (
    <div className="flex flex-col gap-8">
      <p className="text-lg">
        {t("import.summary", { count: data.rows.length })}{" "}
        {t("import.summaryFamilies", { count: data.families.length })}
      </p>

      {data.uncertain.length > 0 && (
        <PageSection title={t("import.decideTitle")} description={t("import.decideHelp")}>
          {resumed > 0 && (
            <output className="block text-sm">{t("import.resumed", { count: resumed })}</output>
          )}
          <ul className="flex flex-col gap-3">
            {data.uncertain.map((u) => (
              <li key={u.id} className="flex flex-col gap-3 rounded-xl border bg-card p-4">
                <p className="font-medium">
                  {t(`import.uncertain.${u.kind}`, {
                    detail:
                      u.kind === "possibleDuplicate"
                        ? who(u.lines[0] ?? 0)
                        : u.kind === "guardianOtherChildren"
                          ? `\u2068${u.detail}\u2069`
                          : showContact(u.detail),
                  })}
                </p>
                <p className="text-sm text-muted-foreground">
                  {u.lines.map((l) => t("import.lineWho", { line: l, name: who(l) })).join(" · ")}
                </p>
                <ToggleGroup
                  aria-label={t("import.decision")}
                  value={[decisions[u.id]].filter((d) => d !== undefined)}
                  onValueChange={(v: string[]) => {
                    const choice = choices[u.kind].find((c) => c === v[0]);
                    if (choice) onDecide(u.id, choice);
                  }}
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
            const rows = f.rowLines.map(row).filter((r) => r !== undefined);
            const guardians = [
              ...new Set(
                rows.map((r) => `${r.guardian.givenName} ${r.guardian.familyName}`.trim()),
              ),
            ];
            return (
              <li key={f.key} className="flex flex-col gap-1 p-3">
                <span className="font-medium">
                  {rows
                    .map((r) => `${r.student.givenName} (${gradeName(r.student.gradeLevel)})`)
                    .join(", ")}
                </span>
                <span className="text-sm text-muted-foreground">
                  {guardians.filter(Boolean).join(", ") || t("import.noGuardian")}
                  {f.matchedBy.length > 0 &&
                    ` · ${t("import.matchedBy", { contact: f.matchedBy.map(showContact).join(", ") })}`}
                </span>
              </li>
            );
          })}
        </ul>
      </PageSection>

      {changes && <PlanTable changes={changes} records={["student", "guardian", "family"]} />}

      <div className="sticky bottom-0 flex flex-col gap-3 border-t bg-background py-4">
        <p className="text-sm text-muted-foreground">{t("import.noMessages")}</p>
        {failed && <ErrorText>{t("import.failed")}</ErrorText>}
        {checkFailed && <ErrorText>{t("import.checkFailed")}</ErrorText>}
        <div className="flex flex-wrap items-center gap-3">
          {changes ? (
            <Button onClick={onImport} disabled={importing || data.rows.length === 0}>
              {importing
                ? t("import.importing")
                : t("import.importButton", { count: data.rows.length })}
            </Button>
          ) : (
            <Button onClick={onCheck} disabled={left > 0 || checking || data.rows.length === 0}>
              {checking ? t("import.checking") : t("import.check")}
            </Button>
          )}
          <Button variant="ghost" onClick={onBack}>
            {t("import.chooseAnother")}
          </Button>
          {left > 0 && <output className="text-sm">{t("import.left", { count: left })}</output>}
        </div>
      </div>
    </div>
  );
}

function ProblemList({ problems }: { problems: ImportPreview["problems"] }) {
  const { t } = useTranslation();
  return (
    <ul className="flex flex-col divide-y rounded-xl border bg-card">
      {problems.map((p, i) => (
        <li key={i} className="flex gap-3 p-3">
          <Badge variant={p.level === "error" ? "destructive" : "warning"} className="shrink-0">
            {t("import.line", { line: p.line })}
          </Badge>
          <span>{t(`import.problem.${p.code}`, { detail: p.detail })}</span>
        </li>
      ))}
    </ul>
  );
}

function Done({
  report,
  csv,
  fileName,
  onAgain,
}: {
  report: ImportReport;
  csv: string;
  fileName: string | undefined;
  onAgain: () => void;
}) {
  const { t } = useTranslation();
  const why = (s: ImportReport["rowsSkipped"][number]) =>
    t(`import.problem.${s.code}`, { detail: s.detail ?? "" });
  return (
    <div className="flex flex-col gap-4 rounded-xl border bg-card p-6" aria-live="polite">
      <h2 className="flex items-center gap-2 font-heading text-lg font-semibold">
        <statusIcon.success className="size-5 text-success" aria-hidden />
        {t("import.doneTitle")}
      </h2>
      <ul className="flex flex-col gap-1">
        <li>{t("import.doneStudents", { count: report.studentsAdded })}</li>
        {report.studentsUpdated > 0 && (
          <li>{t("import.doneUpdated", { count: report.studentsUpdated })}</li>
        )}
        <li>{t("import.doneGuardians", { count: report.guardiansAdded })}</li>
        <li>{t("import.doneFamilies", { count: report.familiesAdded })}</li>
        {report.rowsSkipped.length > 0 && (
          <li>
            {t("import.doneSkipped", {
              count: report.rowsSkipped.length,
              lines: report.rowsSkipped.map((r) => r.line).join(", "),
            })}
          </li>
        )}
      </ul>
      <p className="text-sm text-muted-foreground">{t("import.doneNext")}</p>
      <div className="flex flex-wrap gap-2">
        {report.rowsSkipped.length > 0 && (
          <Button
            variant="outline"
            onClick={() =>
              download(
                `skipped-${fileName ?? "rows.csv"}`,
                skippedCsv(csv, report.rowsSkipped, why),
              )
            }
          >
            <DownloadIcon data-icon="inline-start" />
            {t("import.downloadSkipped")}
          </Button>
        )}
        <Button variant="outline" onClick={onAgain}>
          {t("import.another")}
        </Button>
      </div>
    </div>
  );
}
