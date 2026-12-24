import { AbsenceReasonChoices, errorKind } from "@school-os/contract";
import { useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Field, FieldDescription, FieldLabel } from "@school-os/ui/components/field";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { PageSection } from "@school-os/ui/components/page";
import { QueryError } from "@school-os/ui/components/query-error";
import { Textarea } from "@school-os/ui/components/textarea";
import { toast } from "@school-os/ui/components/toast";
import { useReasonChoices, useReasonWords, useSetReasonChoices } from "../hooks.ts";

/** The ready-made reasons parents pick from when a child is away (issue 769), on School settings. */
export function ReasonChoicesSection() {
  const { t } = useTranslation();
  const choices = useReasonChoices();
  return (
    <PageSection title={t("schoolSettings.absence.title")}>
      {choices.data ? (
        <ChoicesForm saved={choices.data} />
      ) : choices.isError ? (
        <QueryError kind={errorKind(choices.error)} onRetry={choices.refetch} />
      ) : (
        <ListSkeleton rows={2} />
      )}
    </PageSection>
  );
}

function ChoicesForm({ saved }: { saved: string[] }) {
  const { t } = useTranslation();
  const id = useId();
  const words = useReasonWords();
  const save = useSetReasonChoices();
  const [text, setText] = useState(() => saved.map(words.shown).join("\n"));
  const [wrong, setWrong] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (save.isPending) return;
    const lines = text.split("\n").flatMap((line) => words.stored(line.trim()) || []);
    const next = AbsenceReasonChoices.safeParse(lines);
    setWrong(!next.success);
    if (!next.success) return;
    save.mutate(
      { choices: next.data },
      {
        onSuccess: (now) => {
          setText(now.map(words.shown).join("\n"));
          toast.success(t("schoolSettings.saved"));
        },
        onError: () => toast.error(t("schoolSettings.failed")),
      },
    );
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field data-invalid={wrong || undefined}>
        <FieldLabel htmlFor={id}>{t("schoolSettings.absence.choices")}</FieldLabel>
        <Textarea
          id={id}
          dir="auto"
          rows={4}
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-invalid={wrong || undefined}
          aria-describedby={wrong ? `${id}-help ${id}-wrong` : `${id}-help`}
        />
        <FieldDescription id={`${id}-help`}>{t("schoolSettings.absence.help")}</FieldDescription>
        {wrong && (
          <div id={`${id}-wrong`}>
            <ErrorText>{t("schoolSettings.absence.wrong")}</ErrorText>
          </div>
        )}
      </Field>
      <Button type="submit" className="self-start" aria-disabled={save.isPending}>
        {t("schoolSettings.absence.save")}
      </Button>
    </form>
  );
}
