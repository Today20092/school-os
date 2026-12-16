import {
  errorKind,
  RECORD_TEMPLATES,
  type RecordKind,
  type RecordsPreview,
  type SkippedRow,
} from "@school-os/contract";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@school-os/ui/components/alert";
import { Badge } from "@school-os/ui/components/badge";
import { Button } from "@school-os/ui/components/button";
import { ErrorText } from "@school-os/ui/components/error-text";
import { PageSection } from "@school-os/ui/components/page";
import { QueryError } from "@school-os/ui/components/query-error";
import { statusIcon } from "@school-os/ui/lib/icons";
import { DownloadIcon } from "lucide-react";

import { useRecordsCommit, useRecordsPreview } from "../hooks.ts";
import { ColumnMapping, guessMapping, type Mapping } from "./column-mapping.tsx";
import { download, FileChooser, headersOf, PlanTable, skippedCsv } from "./import-files.tsx";

/** The records each kind's preview counts. */
const RECORDS: Record<RecordKind, readonly RecordsPreview["changes"][number]["record"][]> = {
  staff: ["staff"],
  sections: ["section"],
  enrolment: ["enrolment"],
  grades: ["lineItem", "result"],
};

/** Staff, classes, class lists or grades from a CSV (#22): choose, match columns, check, import. */
export function RecordsImport({ kind }: { kind: RecordKind }) {
  const { t } = useTranslation();
  const preview = useRecordsPreview();
  const commit = useRecordsCommit();
  const template = RECORD_TEMPLATES[kind];
  const fields = [
    ...template.required.map((name) => ({ name, required: true })),
    ...template.optional.map((name) => ({ name, required: false })),
  ];
  const [file, setFile] = useState<{ csv: string; name: string; mapping: Mapping }>();
  const [toMap, setToMap] = useState<{
    csv: string;
    name: string;
    headers: string[];
    guess: Mapping;
  }>();
  // An empty required column is named by its label, not the template's column name.
  const why = (s: SkippedRow) => {
    const blank = s.code === "required" && fields.find((f) => f.name === s.detail);
    return t(`import.problem.${s.code}`, {
      detail: blank ? t(`import.field.${blank.name}`) : (s.detail ?? ""),
    });
  };

  const start = (csv: string, name: string, mapping: Mapping) => {
    setToMap(undefined);
    setFile({ csv, name, mapping });
    commit.reset();
    preview.mutate({ kind, csv, mapping, fileName: name });
  };
  const choose = (csv: string, name: string) => {
    const headers = headersOf(csv);
    const { mapping, complete } = guessMapping(kind, fields, headers);
    if (complete) start(csv, name, mapping);
    else setToMap({ csv, name, headers, guess: mapping });
  };
  const reset = () => {
    setFile(undefined);
    setToMap(undefined);
    preview.reset();
    commit.reset();
  };

  if (commit.data && file)
    return (
      <div className="flex flex-col gap-4 rounded-xl border bg-card p-6" aria-live="polite">
        <h2 className="flex items-center gap-2 font-heading text-lg font-bold">
          <statusIcon.success className="size-5 text-success" aria-hidden />
          {t("import.doneTitle")}
        </h2>
        <ul className="flex flex-col gap-1">
          <li>{t("import.doneCreated", { n: commit.data.created })}</li>
          <li>{t("import.doneChanged", { n: commit.data.updated })}</li>
          <li>{t("import.doneLeftOut", { n: commit.data.rowsSkipped.length })}</li>
        </ul>
        <div className="flex flex-wrap gap-2">
          {commit.data.rowsSkipped.length > 0 && (
            <Button
              variant="outline"
              onClick={() =>
                download(`skipped-${file.name}`, skippedCsv(file.csv, commit.data.rowsSkipped, why))
              }
            >
              <DownloadIcon data-icon="inline-start" />
              {t("import.downloadSkipped")}
            </Button>
          )}
          <Button variant="outline" onClick={reset}>
            {t("import.another")}
          </Button>
        </div>
      </div>
    );

  if (toMap)
    return (
      <ColumnMapping
        kind={kind}
        fields={fields}
        headers={toMap.headers}
        initial={toMap.guess}
        onDone={(mapping) => start(toMap.csv, toMap.name, mapping)}
        onBack={reset}
      />
    );

  const data = preview.data;
  if (data && file) {
    if (data.fileProblem)
      return (
        <Alert variant="destructive">
          <statusIcon.destructive aria-hidden />
          <AlertTitle>{t("import.cantRead")}</AlertTitle>
          <AlertDescription>
            {why(data.fileProblem)}
            <div className="mt-3">
              <Button variant="outline" onClick={reset}>
                {t("import.chooseAnother")}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      );
    const toImport = data.changes.filter((c) => c.action !== "skip").length;
    return (
      <div className="flex flex-col gap-8">
        <PlanTable changes={data.changes} records={RECORDS[kind]} />
        {data.rowsSkipped.length > 0 && (
          <PageSection
            title={t("import.errorsTitle", { count: data.rowsSkipped.length })}
            description={t("import.errorsHelp")}
          >
            <ul className="flex flex-col divide-y rounded-xl border bg-card">
              {data.rowsSkipped.map((s) => (
                <li key={s.line} className="flex gap-3 p-3">
                  <Badge variant="destructive" className="shrink-0">
                    {t("import.line", { line: s.line })}
                  </Badge>
                  <span>{why(s)}</span>
                </li>
              ))}
            </ul>
          </PageSection>
        )}
        <div className="sticky bottom-0 flex flex-col gap-3 border-t bg-background py-4">
          <p className="text-sm text-muted-foreground">{t("import.noMessagesRecords")}</p>
          {commit.isError && (
            <ErrorText>
              {t(
                errorKind(commit.error) === "forbidden" && kind === "sections"
                  ? "import.ownClass"
                  : "import.failed",
              )}
            </ErrorText>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button
              onClick={() =>
                commit.mutate({ kind, csv: file.csv, mapping: file.mapping, fileName: file.name })
              }
              disabled={commit.isPending || toImport === 0}
            >
              {commit.isPending ? t("import.importing") : t("import.importRecords")}
            </Button>
            <Button variant="ghost" onClick={reset}>
              {t("import.chooseAnother")}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <PageSection title={t("import.chooseTitle")}>
      <p className="text-sm text-muted-foreground">{t(`import.kindHelp.${kind}`)}</p>
      <FileChooser hint={t(`import.kindHint.${kind}`)} onFile={choose} />
      {preview.isPending && <output className="block">{t("import.reading")}</output>}
      {preview.isError && file && (
        <QueryError
          kind={errorKind(preview.error)}
          onRetry={() => start(file.csv, file.name, file.mapping)}
        />
      )}
      <div>
        <Button
          variant="outline"
          onClick={() =>
            download(
              `${kind}-template.csv`,
              [...template.required, ...template.optional].join(",") + "\n",
            )
          }
        >
          <DownloadIcon data-icon="inline-start" />
          {t("import.template")}
        </Button>
      </div>
    </PageSection>
  );
}
