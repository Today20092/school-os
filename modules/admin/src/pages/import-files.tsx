// What every import on the screen shares (#22): reading the chosen file, the preview of what a run
// will do, and the download of the rows it left out.
import {
  type ImportChange,
  type ImportReason,
  MAX_IMPORT_BYTES,
  parseCsv,
  type RecordChange,
  type SkippedRow,
} from "@school-os/contract";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert as Callout, AlertDescription, AlertTitle } from "@school-os/ui/components/alert";
import { ErrorText } from "@school-os/ui/components/error-text";
import { PageSection } from "@school-os/ui/components/page";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@school-os/ui/components/table";
import { FileUpIcon } from "lucide-react";

export type Change = {
  line: number;
  record: RecordChange["record"] | ImportChange["record"];
  action: "create" | "update" | "skip";
  name: string;
  reason?: ImportReason | undefined;
  flag?: "editedSinceImport" | "readOnly" | undefined;
};

/** A CSV field, quoted when it needs to be. */
const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);

/** Reads a chosen file as UTF-8, refusing one over the size limit or in another encoding (#22). */
async function readFile(file: File): Promise<{ text: string } | { error: "tooBig" | "notUtf8" }> {
  if (file.size > MAX_IMPORT_BYTES) return { error: "tooBig" };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()) };
  } catch {
    return { error: "notUtf8" };
  }
}

export function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

/** The skipped rows as they were in the file, with a column saying why, to fix and import again. */
export function skippedCsv(csv: string, skipped: SkippedRow[], why: (row: SkippedRow) => string) {
  const [header = [], ...rows] = parseCsv(csv);
  const lines = skipped.map((s) => [...(rows[s.line - 2] ?? []), why(s)].map(cell).join(","));
  return [[...header, "problem"].map(cell).join(","), ...lines].join("\n") + "\n";
}

/** The file's header row, read from its start only. */
export const headersOf = (text: string) => parseCsv(text.slice(0, 64 * 1024))[0] ?? [];

/** The drop zone: reads the file as UTF-8 within the size limit, or says what to do instead. */
export function FileChooser({
  hint,
  onFile,
}: {
  hint: string;
  onFile: (text: string, name: string) => void;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState<"readFailed" | "tooBig" | "notUtf8">();
  return (
    <>
      <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed bg-card p-8 text-center focus-within:ring-3 focus-within:ring-ring/50">
        <FileUpIcon className="size-6 text-muted-foreground" aria-hidden />
        <span className="font-medium">{t("import.chooseFile")}</span>
        <span className="text-sm text-muted-foreground">{hint}</span>
        <input
          type="file"
          accept=".csv,text/csv"
          className="sr-only"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            try {
              const read = await readFile(file);
              setFailed("error" in read ? read.error : undefined);
              if ("text" in read) onFile(read.text, file.name);
            } catch {
              setFailed("readFailed");
            }
          }}
        />
      </label>
      {failed && <ErrorText>{t(`import.${failed}`)}</ErrorText>}
    </>
  );
}

const ACTIONS = ["create", "update", "skip"] as const;

/** What the import will do: counts per record and action, then each list. Nothing is saved yet. */
export function PlanTable({
  changes,
  records,
}: {
  changes: Change[];
  records: readonly Change["record"][];
}) {
  const { t } = useTranslation();
  const count = (record: Change["record"], action: Change["action"]) =>
    changes.filter((c) => c.record === record && c.action === action).length;
  const flagged = changes.flatMap((c) => (c.flag ? [{ ...c, flag: c.flag }] : []));
  return (
    <PageSection title={t("import.planTitle")} description={t("import.planHelp")}>
      {flagged.length > 0 && (
        <Callout>
          <AlertTitle>{t("import.flaggedTitle", { count: flagged.length })}</AlertTitle>
          <AlertDescription>
            <ul className="flex flex-col gap-1">
              {flagged.map((c) => (
                <li key={`${c.record}-${c.line}-${c.name}`}>
                  {c.line ? t("import.lineWho", { line: c.line, name: c.name }) : c.name} ·{" "}
                  {t(`import.flag.${c.flag}`)}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Callout>
      )}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>
              <span className="sr-only">{t("import.planRecord")}</span>
            </TableHead>
            {ACTIONS.map((a) => (
              <TableHead key={a} className="text-end">
                {t(`import.action.${a}`)}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {records.map((r) => (
            <TableRow key={r}>
              <TableHead scope="row">{t(`import.record.${r}`)}</TableHead>
              {ACTIONS.map((a) => (
                <TableCell key={a} className="text-end tabular-nums">
                  {count(r, a)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {ACTIONS.map((a) => {
        const list = changes.filter((c) => c.action === a);
        return (
          list.length > 0 && (
            <details key={a} className="rounded-xl border bg-card p-3">
              <summary className="cursor-pointer font-medium">
                {t(`import.action.${a}`)} ({list.length})
              </summary>
              <ul className="mt-2 flex flex-col gap-1 text-sm">
                {list.map((c) => (
                  <li key={`${c.record}-${c.line}-${c.name}`}>
                    {c.line ? t("import.lineWho", { line: c.line, name: c.name }) : c.name} ·{" "}
                    {t(`import.recordOne.${c.record}`)}
                    {c.reason && ` · ${t(`import.reason.${c.reason}`)}`}
                    {c.flag && ` · ${t(`import.flag.${c.flag}`)}`}
                  </li>
                ))}
              </ul>
            </details>
          )
        );
      })}
    </PageSection>
  );
}
