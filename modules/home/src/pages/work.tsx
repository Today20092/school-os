import { hasRole, type WorkAttachment } from "@school-os/contract";
import { useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Field, FieldLabel } from "@school-os/ui/components/field";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { Page, PageHeader, PageSection } from "@school-os/ui/components/page";
import { Textarea } from "@school-os/ui/components/textarea";
import { toast } from "@school-os/ui/components/toast";
import { AttachmentList, AttachmentsField } from "@school-os/ui/components/work-attachments";
import { shortDate } from "@school-os/ui/lib/format";
import { useDraft } from "@school-os/ui/lib/drafts";

import { useAssignment, useFiles, useMe, useSubmitWork } from "../hooks.ts";

/**
 * One assignment for a student (or their parent, read-only): the instructions, their work, and the
 * score and comment once the teacher posts them.
 */
export function WorkPage({
  assignmentId,
  studentId,
}: {
  assignmentId: string;
  studentId?: string | undefined;
}) {
  const { t } = useTranslation();
  const me = useMe();
  const query = useAssignment(assignmentId, studentId);
  const files = useFiles();
  if (query.isError)
    return (
      <Page width="narrow">
        <PageHeader title={t("work.notFound")} />
      </Page>
    );
  if (!query.data) return <ListSkeleton rows={4} />;
  const { assignment, section, submission, result } = query.data;
  const item = assignment.lineItem;
  const own = hasRole(me.person, "student") && (!studentId || studentId === me.person.id);
  const graded = result?.score != null || result?.status === "excused";

  return (
    <Page width="narrow">
      <PageHeader
        title={<span dir="auto">{item.title}</span>}
        description={`${section.courseName} · ${t(`work.kind.${item.kind}`)} · ${t(
          "classes.assignments.due",
          { date: shortDate(item.dueAt) },
        )} · ${t("classes.assignments.outOf", { points: item.pointsPossible })}`}
      />
      <PageSection title={t("work.instructions")}>
        <p className="whitespace-pre-wrap" dir="auto">
          {item.description || t("work.noInstructions")}
        </p>
        <AttachmentList items={assignment.attachments} hrefFor={files.url} />
      </PageSection>

      <PageSection title={t("work.feedback")}>
        {graded ? (
          <div className="flex flex-col gap-2">
            <p className="text-2xl font-semibold tabular-nums">
              {result.status === "excused"
                ? t("work.status.excused")
                : t("work.scoreOf", { score: result.score, points: item.pointsPossible })}
            </p>
            {result.comment && (
              <p className="whitespace-pre-wrap" dir="auto">
                {result.comment}
              </p>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t("work.awaiting")}</p>
        )}
      </PageSection>

      <PageSection title={t("work.yourWork")}>
        {assignment.submission === "paper" && <p>{t("work.paperNote")}</p>}
        {assignment.submission === "none" && <p>{t("work.noneNote")}</p>}
        {submission && (
          <div className="flex flex-col gap-2 rounded-lg bg-muted p-3 text-sm">
            <p className="text-muted-foreground">
              {t("work.turnedInOn", { date: shortDate(submission.submittedAt) })}
              {result?.status === "late" && ` · ${t("work.status.late")}`}
            </p>
            {submission.text && (
              <p className="whitespace-pre-wrap" dir="auto">
                {submission.text}
              </p>
            )}
            <AttachmentList items={submission.attachments} hrefFor={files.url} />
          </div>
        )}
        {own && assignment.submission === "online" && (
          <HandIn assignmentId={assignmentId} again={Boolean(submission)} />
        )}
      </PageSection>
    </Page>
  );
}

function HandIn({ assignmentId, again }: { assignmentId: string; again: boolean }) {
  const { t } = useTranslation();
  const submit = useSubmitWork();
  const files = useFiles();
  const id = useId();
  const [text, setText] = useDraft(`hand-in:${assignmentId}`);
  const [attachments, setAttachments] = useState<WorkAttachment[]>([]);
  const [empty, setEmpty] = useState(false);

  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() && attachments.length === 0) return setEmpty(true);
    setEmpty(false);
    submit.mutate(
      { assignmentId, text, attachments },
      {
        onSuccess: () => {
          toast.add({ title: t("work.sent"), type: "success" });
          setText("");
          setAttachments([]);
        },
      },
    );
  };

  return (
    <form onSubmit={send} noValidate className="flex flex-col gap-3">
      <Field>
        <FieldLabel htmlFor={id}>{t("work.answer")}</FieldLabel>
        <Textarea
          id={id}
          dir="auto"
          rows={5}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </Field>
      <AttachmentsField
        value={attachments}
        onChange={setAttachments}
        upload={files.upload}
        hrefFor={files.url}
        labels={{
          addFile: t("work.addFile"),
          uploading: t("work.uploading"),
          uploadFailed: t("work.uploadFailed"),
          link: t("work.link"),
          addLink: t("work.addLink"),
          badLink: t("work.badLink"),
          remove: (name) => t("work.remove", { name }),
        }}
      />
      {empty && <ErrorText>{t("work.needSomething")}</ErrorText>}
      {submit.isError && <ErrorText>{t("work.notSent")}</ErrorText>}
      <div>
        <Button type="submit" disabled={submit.isPending}>
          {again ? t("work.turnInAgain") : t("work.turnIn")}
        </Button>
      </div>
    </form>
  );
}
