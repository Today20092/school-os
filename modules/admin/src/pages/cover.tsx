import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Field, FieldError, FieldGroup, FieldLabel } from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import { Page, PageHeader } from "@school-os/ui/components/page";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@school-os/ui/components/select";

import { holds } from "@school-os/contract";
import { useFormat } from "../format.ts";
import { useAllSections, useGrantCover, useMe, useTeachers } from "../hooks.ts";

type Option = { value: string; label: string };

/** Principal and office give a substitute a class's roster and register for some days (issue 121). */
export function CoverPage() {
  const { t } = useTranslation();
  const { personName, shortDate } = useFormat();
  const me = useMe();
  const allowed = holds(me.person, "grantCover");
  const sections = useAllSections(allowed);
  const teachers = useTeachers(allowed);
  const grant = useGrantCover();
  const [sectionId, setSectionId] = useState("");
  const [teacherId, setTeacherId] = useState("");
  const [startsOn, setStartsOn] = useState(me.today);
  const [endsOn, setEndsOn] = useState(me.today);
  const [done, setDone] = useState("");

  if (!allowed)
    return (
      <Page width="narrow">
        <PageHeader title={t("cover.title")} />
        <p className="text-muted-foreground">{t("cover.notAllowed")}</p>
      </Page>
    );

  const sectionOptions = (sections.data ?? []).map((s) => ({
    value: s.id,
    label: t("cover.sectionOption", { course: s.courseName, room: s.room }),
  }));
  const teacherOptions = (teachers.data ?? []).map((p) => ({ value: p.id, label: personName(p) }));
  const backwards = endsOn < startsOn;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!sectionId || !teacherId || backwards) return;
    setDone("");
    grant.mutate(
      { sectionId, teacherId, startsOn, endsOn },
      {
        onSuccess: () =>
          setDone(
            t("cover.granted", {
              teacher: teacherOptions.find((o) => o.value === teacherId)?.label,
              course: sections.data?.find((s) => s.id === sectionId)?.courseName,
              startsOn: shortDate(startsOn),
              endsOn: shortDate(endsOn),
            }),
          ),
      },
    );
  };

  return (
    <Page width="narrow">
      <PageHeader title={t("cover.title")} description={t("cover.description")} />
      {(sections.isPending || teachers.isPending) && (
        <p className="text-muted-foreground">{t("cover.loading")}</p>
      )}
      {(sections.isError || teachers.isError) && <ErrorText>{t("cover.failed")}</ErrorText>}
      {sections.data && teachers.data && (
        <form onSubmit={submit} className="flex flex-col gap-6">
          <FieldGroup>
            <Choice
              label={t("cover.section")}
              options={sectionOptions}
              value={sectionId}
              onChange={setSectionId}
            />
            <Choice
              label={t("cover.teacher")}
              options={teacherOptions}
              value={teacherId}
              onChange={setTeacherId}
            />
            <Field>
              <FieldLabel htmlFor="cover-starts">{t("cover.startsOn")}</FieldLabel>
              <Input
                id="cover-starts"
                type="date"
                required
                value={startsOn}
                onChange={(e) => setStartsOn(e.target.value)}
              />
            </Field>
            <Field data-invalid={backwards || undefined}>
              <FieldLabel htmlFor="cover-ends">{t("cover.endsOn")}</FieldLabel>
              <Input
                id="cover-ends"
                type="date"
                required
                min={startsOn}
                value={endsOn}
                aria-invalid={backwards || undefined}
                aria-describedby={backwards ? "cover-ends-error" : undefined}
                onChange={(e) => setEndsOn(e.target.value)}
              />
              {backwards && (
                <FieldError id="cover-ends-error">{t("cover.endsBeforeStart")}</FieldError>
              )}
            </Field>
          </FieldGroup>
          <div>
            <Button
              type="submit"
              disabled={grant.isPending || !sectionId || !teacherId || backwards}
            >
              {t("cover.submit")}
            </Button>
          </div>
          <div aria-live="polite" className="text-sm empty:hidden">
            {done && <p>{done}</p>}
            {grant.isError && <p className="text-destructive">{t("cover.grantFailed")}</p>}
          </div>
        </form>
      )}
    </Page>
  );
}

function Choice(props: {
  label: string;
  options: Option[];
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <Field>
      <FieldLabel htmlFor={id}>{props.label}</FieldLabel>
      <Select
        items={props.options}
        value={props.value || null}
        onValueChange={(v) => props.onChange(typeof v === "string" ? v : "")}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {props.options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}
