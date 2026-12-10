import { ShieldAlertIcon } from "lucide-react";
import { useState } from "react";
import { useDraft } from "@school-os/ui/lib/drafts";
import { useTranslation } from "react-i18next";
import {
  ProjectLabel,
  type AuditEntry,
  type Person,
  type Project,
  type ProjectStage,
} from "@school-os/contract";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Button } from "@school-os/ui/components/button";
import { Checkbox } from "@school-os/ui/components/checkbox";
import { Field, FieldDescription, FieldLabel } from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@school-os/ui/components/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@school-os/ui/components/dialog";
import { Textarea } from "@school-os/ui/components/textarea";
import {
  useCommentProject,
  useCreateProject,
  useDeleteProject,
  useMoveProject,
  useUpdateProject,
} from "../hooks.ts";
import { nameOf, personName, shortDate } from "../labels.ts";

/** A move that needs a next step or who it waits on; from a drag it also carries the drop position. */
export type PendingMove = { stage: ProjectStage; position?: number | undefined };

export function LabelChips({ labels }: { labels: Project["labels"] }) {
  const { t } = useTranslation();
  if (labels.length === 0) return null;
  return (
    <ul aria-label={t("projects.labels")} className="flex flex-wrap gap-1">
      {labels.map((l) => (
        // Labels are categories, so they stay neutral (docs/design-system.md).
        <li key={l} className="rounded-sm border px-1.5 text-xs font-medium">
          {t(`projects.label.${l}`)}
        </li>
      ))}
    </ul>
  );
}

export function ChangeLog({ log, staff }: { log: AuditEntry[]; staff: Person[] }) {
  const { t, i18n } = useTranslation();
  const name = (id: string) => nameOf(staff, id, i18n.language);
  return (
    <ol className="flex flex-col divide-y rounded-xl border bg-card text-sm">
      {log.map((e) => (
        <li key={e.id} className="flex flex-col gap-1 p-3 sm:flex-row sm:justify-between sm:gap-3">
          <span>
            {e.action === "project.moved"
              ? t("projects.logMoved", {
                  who: name(e.actorId),
                  title: e.title,
                  from: t(`projects.stage.${e.from}`),
                  to: t(`projects.stage.${e.to}`),
                })
              : e.action === "project.deleted"
                ? t("projects.logDeleted", { who: name(e.actorId), title: e.title })
                : null}
          </span>
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {new Intl.DateTimeFormat(i18n.language, {
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            }).format(new Date(e.at))}
          </span>
        </li>
      ))}
    </ol>
  );
}

function PrivacyNote() {
  const { t } = useTranslation();
  return (
    <p className="flex gap-2 rounded-lg border bg-muted p-3 text-sm text-foreground">
      <ShieldAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>{t("projects.privacy")}</span>
    </p>
  );
}

function LabelPicker({
  value,
  onChange,
}: {
  value: ProjectLabel[];
  onChange: (labels: ProjectLabel[]) => void;
}) {
  const { t } = useTranslation();
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-sm font-medium">{t("projects.labels")}</legend>
      {ProjectLabel.options.map((key) => (
        <label key={key} className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={value.includes(key)}
            onCheckedChange={(checked) =>
              onChange(checked ? [...value, key] : value.filter((l) => l !== key))
            }
          />
          <span className="font-medium">{t(`projects.label.${key}`)}</span>
        </label>
      ))}
    </fieldset>
  );
}

export function ProjectSheet({
  project: p,
  staff,
  log,
  editable,
  deletable,
  pending,
  onClose,
}: {
  project?: Project | undefined;
  staff: Person[];
  log: AuditEntry[];
  editable: boolean;
  deletable: boolean;
  pending?: PendingMove | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const close = () => {
    setEditing(false);
    onClose();
  };
  return (
    <Dialog open={!!p} onOpenChange={(o) => !o && close()}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 p-0 sm:max-w-xl overflow-y-auto">
        {p &&
          (editing ? (
            <EditForm key={p.id} project={p} staff={staff} onDone={() => setEditing(false)} />
          ) : (
            <Details
              // A fresh view per project, so a half-typed comment never moves to another one.
              key={p.id}
              project={p}
              staff={staff}
              log={log}
              deletable={deletable}
              asking={editable && pending && pending.stage !== p.stage ? pending : undefined}
              onClose={close}
            />
          ))}
        {p && !editing && editable && (
          <DialogFooter className="sticky bottom-0 mx-0 mb-0">
            <Button variant="outline" onClick={() => setEditing(true)}>
              {t("projects.edit")}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Details({
  project: p,
  staff,
  log,
  deletable,
  asking,
  onClose,
}: {
  project: Project;
  staff: Person[];
  log: AuditEntry[];
  deletable: boolean;
  asking?: PendingMove | undefined;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const move = useMoveProject();
  const remove = useDeleteProject();
  const comment = useCommentProject();
  const [confirming, setConfirming] = useState(false);
  const [detail, setDetail] = useState("");
  const [note, setNote] = useDraft(`project-note:${p.id}`);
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
              move.mutate(
                {
                  id: p.id,
                  stage: asking.stage,
                  ...(asking.position !== undefined && { position: asking.position }),
                  ...(asking.stage === "waiting" ? { waitingOn: detail } : { nextStep: detail }),
                },
                { onSuccess: onClose },
              );
            }}
          >
            <Field>
              <FieldLabel htmlFor="move-detail">
                {asking.stage === "waiting" ? t("projects.askWaiting") : t("projects.askNext")}
              </FieldLabel>
              <Input
                id="move-detail"
                required
                maxLength={200}
                value={detail}
                onChange={(e) => setDetail(e.target.value)}
              />
            </Field>
            {move.isError && <ErrorText>{t("projects.notSaved")}</ErrorText>}
            <Button type="submit" disabled={move.isPending}>
              {t("projects.moveButton", { stage: t(`projects.stage.${asking.stage}`) })}
            </Button>
          </form>
        )}
        <LabelChips labels={p.labels} />
        {p.description && <p dir="auto">{p.description}</p>}
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
          {p.stage === "doing" && p.nextStep && (
            <>
              <dt className="text-muted-foreground">{t("projects.nextStep")}</dt>
              <dd dir="auto">{p.nextStep}</dd>
            </>
          )}
          {p.stage === "waiting" && p.waitingOn && (
            <>
              <dt className="text-muted-foreground">{t("projects.waitingOnLabel")}</dt>
              <dd dir="auto">{p.waitingOn}</dd>
            </>
          )}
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
          <h3 id="comments" className="font-heading font-semibold">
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
              comment.mutate({ id: p.id, body: note }, { onSuccess: () => setNote("") });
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
            <h3 id="project-history" className="font-heading font-semibold">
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

/** Main's card form: title, description, owner, due date and labels. Moves stay on the board. */
function EditForm({
  project: p,
  staff,
  onDone,
}: {
  project: Project;
  staff: Person[];
  onDone: () => void;
}) {
  const { t, i18n } = useTranslation();
  const update = useUpdateProject();
  const [form, setForm] = useState({
    title: p.title,
    description: p.description ?? "",
    ownerId: p.ownerId,
    dueOn: p.dueOn ?? "",
    labels: p.labels,
  });
  const people = staff.map((s) => ({ value: s.id, label: personName(s, i18n.language) }));

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        update.mutate({ id: p.id, ...form, dueOn: form.dueOn || null }, { onSuccess: onDone });
      }}
    >
      <DialogHeader className="gap-0.5 p-4 pe-12">
        <DialogTitle>{t("projects.edit")}</DialogTitle>
        <DialogDescription dir="auto">{p.title}</DialogDescription>
      </DialogHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pb-4">
        <PrivacyNote />
        <Field>
          <FieldLabel htmlFor="ep-title">{t("projects.titleLabel")}</FieldLabel>
          <Input
            id="ep-title"
            required
            maxLength={120}
            value={form.title}
            onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="ep-desc">
            {t("projects.descriptionLabel")}{" "}
            <span className="font-normal text-muted-foreground">{t("projects.optional")}</span>
          </FieldLabel>
          <Textarea
            id="ep-desc"
            rows={3}
            maxLength={1000}
            value={form.description}
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="ep-owner">{t("projects.ownerLabel")}</FieldLabel>
          <Select
            items={people}
            value={form.ownerId}
            onValueChange={(v) => v && setForm((f) => ({ ...f, ownerId: v }))}
          >
            <SelectTrigger id="ep-owner">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {people.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor="ep-due">
            {t("projects.dueLabel")}{" "}
            <span className="font-normal text-muted-foreground">{t("projects.optional")}</span>
          </FieldLabel>
          <Input
            id="ep-due"
            type="date"
            className="w-auto self-start"
            value={form.dueOn}
            onChange={(e) => setForm((f) => ({ ...f, dueOn: e.target.value }))}
          />
        </Field>
        <LabelPicker
          value={form.labels}
          onChange={(labels) => setForm((f) => ({ ...f, labels }))}
        />
        {update.isError && <ErrorText>{t("projects.notSaved")}</ErrorText>}
      </div>
      <DialogFooter className="mx-0 mb-0">
        <Button type="button" variant="outline" onClick={onDone}>
          {t("projects.cancel")}
        </Button>
        <Button type="submit" loading={update.isPending}>
          {t("projects.save")}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function NewProjectSheet({
  open,
  ownerId,
  onClose,
  onCreated,
}: {
  open: boolean;
  ownerId: string;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { t } = useTranslation();
  const create = useCreateProject();
  const empty = { title: "", description: "", nextStep: "", dueOn: "" };
  const [form, setForm] = useState(empty);
  const [labels, setLabels] = useState<ProjectLabel[]>([]);
  const set =
    (key: keyof typeof empty) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setForm((f) => ({ ...f, [key]: e.target.value }));

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 p-0 sm:max-w-xl">
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault();
            // shortcut: the creator owns the project; another owner is chosen with Edit details.
            create.mutate(
              { ...form, ownerId, labels },
              {
                onSuccess: (p) => {
                  setForm(empty);
                  setLabels([]);
                  onClose();
                  onCreated(p.id);
                },
              },
            );
          }}
        >
          <DialogHeader className="gap-0.5 p-4 pe-12">
            <DialogTitle>{t("projects.new")}</DialogTitle>
            <DialogDescription>{t("projects.noStudents")}</DialogDescription>
          </DialogHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
            <PrivacyNote />
            <Field>
              <FieldLabel htmlFor="np-title">{t("projects.titleLabel")}</FieldLabel>
              <Input
                id="np-title"
                required
                maxLength={120}
                value={form.title}
                onChange={set("title")}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="np-desc">{t("projects.descriptionLabel")}</FieldLabel>
              <Textarea
                id="np-desc"
                rows={3}
                maxLength={1000}
                value={form.description}
                onChange={set("description")}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="np-next">{t("projects.nextStep")}</FieldLabel>
              <Input
                id="np-next"
                maxLength={200}
                value={form.nextStep}
                onChange={set("nextStep")}
              />
              <FieldDescription>{t("projects.nextStepHelp")}</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="np-due">{t("projects.dueLabel")}</FieldLabel>
              <Input
                id="np-due"
                type="date"
                className="w-auto self-start"
                value={form.dueOn}
                onChange={set("dueOn")}
              />
            </Field>
            <LabelPicker value={labels} onChange={setLabels} />
            {create.isError && <ErrorText>{t("projects.notSaved")}</ErrorText>}
          </div>
          <DialogFooter className="mx-0 mb-0">
            <Button type="submit" disabled={create.isPending}>
              {t("projects.add")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
