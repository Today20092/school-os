import { useEffect, useState } from "react";
import { saveWithDraft, useDraft, useDraftReceipt } from "@school-os/ui/lib/drafts";
import { useTranslation } from "react-i18next";
import type { AuditEntry, Person, PersonId, Project } from "@school-os/contract";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Button } from "@school-os/ui/components/button";
import { Field, FieldDescription, FieldLabel } from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import { DialogDescription, DialogHeader, DialogTitle } from "@school-os/ui/components/dialog";
import { Textarea } from "@school-os/ui/components/textarea";
import type { PendingMove } from "../board.ts";
import { useCommentProject, useDeleteProject, useMoveProject } from "../hooks.ts";
import { nameOf, shortDate } from "../labels.ts";
import { ChangeLog } from "./change-log.tsx";
import { LabelChips } from "./labels.tsx";
import { NEXT_UP, ProjectSteps } from "./project-steps.tsx";

/** A project's steps, details, comments and history, the question a pending move asks, and delete. */
export function Details({
  project: p,
  staff,
  left,
  log,
  meId,
  today,
  editable,
  deletable,
  asking,
  onAsk,
  onClose,
}: {
  project: Project;
  staff: Person[];
  /** Those of `staff` who left the school. */
  left: readonly string[] | undefined;
  log: AuditEntry[];
  meId: PersonId;
  today: string;
  editable: boolean;
  deletable: boolean;
  asking?: PendingMove | undefined;
  onAsk: (move: PendingMove | undefined) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const move = useMoveProject();
  const remove = useDeleteProject();
  const comment = useCommentProject();
  const [confirming, setConfirming] = useState(false);
  const [detail, setDetail] = useState("");
  const draftKey = `project-note:${p.id}`;
  const [note, setNote] = useDraft(draftKey);
  useDraftReceipt(draftKey, () => setNote(""));
  // "Waiting for someone?" is further down, so the question it opens takes the keyboard.
  useEffect(() => {
    if (asking?.stay) document.getElementById("move-detail")?.focus();
  }, [asking?.stay]);
  const name = (id: string) => nameOf(staff, id, i18n.language);

  return (
    <>
      <DialogHeader className="gap-0.5 p-4 pe-12">
        <DialogTitle dir="auto">{p.title}</DialogTitle>
        <DialogDescription>
          {t(`projects.stage.${p.stage}`)} · {t("projects.owner", { name: name(p.ownerId) })}
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-5 px-4 pb-6 text-sm">
        {asking && (
          <form
            className="flex flex-col gap-3 rounded-xl border p-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (move.isPending) return;
              move.mutate(
                {
                  id: p.id,
                  stage: asking.stage,
                  ...(asking.position !== undefined && { position: asking.position }),
                  ...(asking.stage === "waiting" ? { waitingOn: detail } : { firstStep: detail }),
                },
                {
                  onSuccess: () => {
                    if (!asking.stay) {
                      onClose();
                      return;
                    }
                    onAsk(undefined);
                    setDetail("");
                    // The question is gone, so the keyboard goes to what the project shows next.
                    document.getElementById(NEXT_UP)?.focus();
                  },
                },
              );
            }}
          >
            <Field>
              <FieldLabel htmlFor="move-detail">
                {asking.stage === "waiting" ? t("projects.askWaiting") : t("projects.askFirst")}
              </FieldLabel>
              <Input
                id="move-detail"
                required
                maxLength={200}
                value={detail}
                onChange={(e) => setDetail(e.target.value)}
              />
              {asking.stage === "waiting" && (
                <FieldDescription>{t("projects.askWaitingHelp")}</FieldDescription>
              )}
            </Field>
            {move.isError && <ErrorText>{t("projects.notSaved")}</ErrorText>}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" className="max-sm:min-h-11" disabled={move.isPending}>
                {asking.stay
                  ? t("projects.save")
                  : t("projects.moveButton", { stage: t(`projects.stage.${asking.stage}`) })}
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="max-sm:min-h-11"
                onClick={() => (asking.stay ? onAsk(undefined) : onClose())}
              >
                {t("projects.cancel")}
              </Button>
            </div>
          </form>
        )}
        <p className="text-muted-foreground">{t(`projects.visibility.${p.visibility}See`)}</p>
        <LabelChips labels={p.labels} />
        {p.description && <p dir="auto">{p.description}</p>}
        <ProjectSteps
          project={p}
          staff={staff}
          left={left}
          meId={meId}
          today={today}
          editable={editable}
          asking={!!asking}
          onWait={() => onAsk({ stage: "waiting", stay: true })}
        />
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
          {p.helperIds.length > 0 && (
            <>
              <dt className="text-muted-foreground">{t("projects.helpers")}</dt>
              <dd>{p.helperIds.map(name).join(", ")}</dd>
            </>
          )}
          {p.dueOn && (
            <>
              <dt className="text-muted-foreground">{t("projects.dueLabel")}</dt>
              <dd>{shortDate(p.dueOn, i18n.language)}</dd>
            </>
          )}
        </dl>
        {p.links.length > 0 && (
          <ul className="flex flex-col gap-1">
            {p.links.map((l) => (
              <li key={l.url}>
                <a href={l.url} target="_blank" rel="noreferrer" className="underline">
                  {l.label}
                </a>
              </li>
            ))}
          </ul>
        )}
        <section aria-labelledby="comments" className="flex flex-col gap-3">
          <h3 id="comments" className="font-heading font-bold">
            {t("projects.comments")}
          </h3>
          {p.comments.length === 0 && (
            <p className="text-muted-foreground">{t("projects.noComments")}</p>
          )}
          <ul className="flex flex-col gap-3">
            {p.comments.map((c, i) => (
              <li key={i} className="flex flex-col gap-0.5">
                <span className="text-muted-foreground">
                  {name(c.authorId)} · {shortDate(c.at, i18n.language)}
                </span>
                <span dir="auto">{c.body}</span>
              </li>
            ))}
          </ul>
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (comment.isPending) return;
              // The form shows a failed comment from `comment.isError`.
              saveWithDraft({ [draftKey]: note }, () =>
                comment.mutateAsync({ id: p.id, body: note }),
              ).then(
                ({ draftUnchanged }) => draftUnchanged && setNote(""),
                () => {},
              );
            }}
          >
            <FieldLabel htmlFor="project-comment" className="sr-only">
              {t("projects.addComment")}
            </FieldLabel>
            <Textarea
              id="project-comment"
              rows={2}
              required
              maxLength={2000}
              placeholder={t("projects.addComment")}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            {comment.isError && <ErrorText>{t("projects.notSaved")}</ErrorText>}
            <Button
              type="submit"
              variant="outline"
              className="self-start"
              disabled={comment.isPending}
            >
              {t("projects.post")}
            </Button>
          </form>
        </section>
        {log.length > 0 && (
          <section aria-labelledby="project-history" className="flex flex-col gap-2">
            <h3 id="project-history" className="font-heading font-bold">
              {t("projects.history")}
            </h3>
            <ChangeLog log={log} staff={staff} />
          </section>
        )}
        {deletable && (
          <div className="flex flex-col gap-2 border-t pt-4">
            {confirming ? (
              <>
                <p>{t("projects.deleteConfirm", { title: p.title })}</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="danger"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate({ id: p.id }, { onSuccess: onClose })}
                  >
                    {t("projects.deleteYes")}
                  </Button>
                  <Button variant="outline" onClick={() => setConfirming(false)}>
                    {t("projects.keep")}
                  </Button>
                </div>
                {remove.isError && <ErrorText>{t("projects.notSaved")}</ErrorText>}
              </>
            ) : (
              <Button
                variant="destructive"
                className="self-start"
                onClick={() => setConfirming(true)}
              >
                {t("projects.delete")}
              </Button>
            )}
          </div>
        )}
      </div>
    </>
  );
}
