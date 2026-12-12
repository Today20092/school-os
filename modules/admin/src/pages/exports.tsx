import { useId, useRef, useState } from "react";
import { holds } from "@school-os/contract";
import { useTranslation } from "react-i18next";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Button } from "@school-os/ui/components/button";
import { Checkbox } from "@school-os/ui/components/checkbox";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@school-os/ui/components/field";
import { Textarea } from "@school-os/ui/components/textarea";
import { Page, PageHeader, PageSection } from "@school-os/ui/components/page";
import { DownloadIcon } from "lucide-react";

import { zip } from "../zip.ts";
import { useFullExport, useMe, useOneRosterExport } from "../hooks.ts";

/**
 * Data that leaves the school for its learning tools (#35). One OneRoster file
 * set keeps Clever, ClassLink and the tools behind them up to date. For now a
 * download; the nightly SFTP push needs the real server.
 */
export function ExportsPage() {
  const { t } = useTranslation();
  const me = useMe();
  const exp = useOneRosterExport();
  const full = useFullExport();
  const [email, setEmail] = useState(true);
  const [parents, setParents] = useState(false);
  const [messages, setMessages] = useState(false);
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const reasonId = useId();
  const messagesId = useId();
  const reasonBox = useRef<HTMLTextAreaElement>(null);

  if (!holds(me.person, "exportRecords"))
    return (
      <Page width="narrow">
        <PageHeader title={t("exports.title")} />
        <p className="text-muted-foreground">{t("exports.notAllowed")}</p>
      </Page>
    );

  const save = (name: string) => (files: Record<string, string>) => {
    const url = URL.createObjectURL(zip(files));
    Object.assign(document.createElement("a"), { href: url, download: name }).click();
    URL.revokeObjectURL(url);
  };
  const download = () =>
    exp.mutate({ email, parents }, { onSuccess: save(`oneroster-${me.today}.zip`) });

  const short = messages && reason.trim().length < 3;
  const downloadAll = () => {
    setTried(true);
    if (short) {
      reasonBox.current?.focus();
      return;
    }
    full.mutate(messages ? { messagesReason: reason.trim() } : undefined, {
      onSuccess: save(`school-data-${me.today}.zip`),
    });
  };

  const rows = (text: string) => text.trimEnd().split("\r\n").length - 1;

  return (
    <Page width="narrow">
      <PageHeader title={t("exports.title")} description={t("exports.description")} />
      <PageSection title={t("exports.oneRoster")} description={t("exports.oneRosterHelp")}>
        <fieldset className="flex flex-col gap-3 rounded-xl border bg-card p-4">
          <legend className="sr-only">{t("exports.include")}</legend>
          <label className="grid grid-cols-[auto_1fr] items-start gap-x-3">
            <input
              type="checkbox"
              className="mt-1 size-4 accent-primary"
              checked={email}
              onChange={(e) => setEmail(e.target.checked)}
            />
            <span className="font-medium">{t("exports.email")}</span>
            <span className="col-start-2 text-sm text-muted-foreground">
              {t("exports.emailHelp")}
            </span>
          </label>
          <label className="grid grid-cols-[auto_1fr] items-start gap-x-3">
            <input
              type="checkbox"
              className="mt-1 size-4 accent-primary"
              checked={parents}
              onChange={(e) => setParents(e.target.checked)}
            />
            <span className="font-medium">{t("exports.parents")}</span>
            <span className="col-start-2 text-sm text-muted-foreground">
              {t("exports.parentsHelp")}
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
        {exp.isError && <ErrorText>{t("exports.failed")}</ErrorText>}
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
                  <span className="text-muted-foreground tabular-nums">
                    {t("exports.rows", { count: rows(text) })}
                  </span>
                </li>
              ))}
          </ul>
        )}
        <p className="text-sm text-muted-foreground">{t("exports.later")}</p>
      </PageSection>
      <PageSection title={t("exports.full")} description={t("exports.fullHelp")}>
        <div className="flex flex-col gap-3 rounded-xl border bg-card p-4">
          <Field orientation="horizontal">
            <Checkbox
              id={messagesId}
              checked={messages}
              onCheckedChange={setMessages}
              aria-describedby={`${messagesId}-help`}
            />
            <FieldContent>
              <FieldLabel htmlFor={messagesId}>{t("exports.messages")}</FieldLabel>
              <FieldDescription id={`${messagesId}-help`}>
                {t("exports.messagesHelp")}
              </FieldDescription>
            </FieldContent>
          </Field>
          {messages && (
            <Field data-invalid={(tried && short) || undefined}>
              <FieldLabel htmlFor={reasonId}>{t("exports.messagesReason")}</FieldLabel>
              <Textarea
                id={reasonId}
                dir="auto"
                rows={3}
                maxLength={500}
                value={reason}
                ref={reasonBox}
                onChange={(e) => setReason(e.target.value)}
                aria-invalid={(tried && short) || undefined}
                aria-describedby={tried && short ? `${reasonId}-error` : undefined}
              />
              {tried && short && (
                <ErrorText id={`${reasonId}-error`}>{t("exports.messagesReasonNeeded")}</ErrorText>
              )}
            </Field>
          )}
        </div>
        <div>
          <Button variant="outline" onClick={downloadAll} disabled={full.isPending}>
            <DownloadIcon data-icon="inline-start" />
            {full.isPending ? t("exports.fullPreparing") : t("exports.fullDownload")}
          </Button>
        </div>
        {full.isError && <ErrorText>{t("exports.failed")}</ErrorText>}
      </PageSection>
    </Page>
  );
}
