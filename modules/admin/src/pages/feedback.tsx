import { useState } from "react";
import { errorKind, FeedbackStatus, holds, type Feedback } from "@school-os/contract";
import { useTranslation } from "react-i18next";
import { Badge } from "@school-os/ui/components/badge";
import { Button } from "@school-os/ui/components/button";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Page, PageHeader } from "@school-os/ui/components/page";
import { QueryError } from "@school-os/ui/components/query-error";
import { toast } from "@school-os/ui/components/toast";
import { ToggleGroup, ToggleGroupItem } from "@school-os/ui/components/toggle-group";

import { useFormat } from "../format.ts";
import { useFeedback, useMe, useSetFeedbackStatus } from "../hooks.ts";

/** Every note from the feedback button, for the principal to read and mark as dealt with (issue 377). */
export function FeedbackPage() {
  const { t } = useTranslation();
  const me = useMe();
  const allowed = holds(me.person, "readFeedback");
  const data = useFeedback(allowed);
  const [status, setStatus] = useState<FeedbackStatus>("open");

  if (!allowed)
    return (
      <Page width="narrow">
        <PageHeader title={t("feedbackList.title")} />
        <p className="text-muted-foreground">{t("feedbackList.notAllowed")}</p>
      </Page>
    );

  const notes = data.data?.filter((f) => f.status === status) ?? [];
  return (
    <Page width="narrow">
      <PageHeader title={t("feedbackList.title")} description={t("feedbackList.description")} />
      <ToggleGroup
        aria-label={t("feedbackList.show")}
        value={[status]}
        // One is always chosen: tapping the chosen one again sends nothing.
        onValueChange={(v) => setStatus((s) => FeedbackStatus.options.find((o) => o === v[0]) ?? s)}
        variant="outline"
      >
        {FeedbackStatus.options.map((s) => (
          <ToggleGroupItem key={s} value={s}>
            {t(`feedbackList.status.${s}`)}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {data.isLoadingError && <QueryError kind={errorKind(data.error)} onRetry={data.refetch} />}
      {data.data && notes.length === 0 && (
        <p className="text-sm text-muted-foreground">{t(`feedbackList.none.${status}`)}</p>
      )}
      <ul className="flex flex-col gap-3">
        {notes.map((f) => (
          <li key={f.id}>
            <NoteCard note={f} />
          </li>
        ))}
      </ul>
    </Page>
  );
}

function NoteCard({ note }: { note: Feedback }) {
  const { t } = useTranslation();
  const { shortDate, time } = useFormat();
  const change = useSetFeedbackStatus();
  const next = note.status === "open" ? "resolved" : "open";
  return (
    <article className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary">{t(`feedback.category.${note.category}`)}</Badge>
        {note.errorRef && (
          <Badge variant="outline" className="font-mono">
            <bdi dir="ltr">{note.errorRef}</bdi>
          </Badge>
        )}
      </div>
      <p dir="auto" className="text-sm break-words whitespace-pre-wrap">
        {note.note || <span className="text-muted-foreground">{t("feedbackList.noNote")}</span>}
      </p>
      <p className="text-xs text-muted-foreground">
        <bdi>{note.personName}</bdi> · {shortDate(note.at)}, {time(note.at)} ·{" "}
        <bdi dir="ltr" className="break-all">
          {note.page}
        </bdi>
      </p>
      <Button
        variant="outline"
        className="self-start"
        disabled={change.isPending}
        onClick={() =>
          change.mutate(
            { id: note.id, status: next },
            // The note leaves this list, so say where it went.
            { onSuccess: () => toast.add({ title: t(`feedbackList.moved.${next}`) }) },
          )
        }
      >
        {t(`feedbackList.mark.${next}`)}
      </Button>
      {change.isError && <ErrorText>{t("feedbackList.notSaved")}</ErrorText>}
    </article>
  );
}
