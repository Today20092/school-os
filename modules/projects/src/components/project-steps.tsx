import { EllipsisIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  errorKind,
  nextStepOf,
  PersonId,
  type Person,
  type Project,
  type ProjectStep,
} from "@school-os/contract";
import { Badge } from "@school-os/ui/components/badge";
import { Button, buttonVariants } from "@school-os/ui/components/button";
import { Checkbox } from "@school-os/ui/components/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@school-os/ui/components/dropdown-menu";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Field, FieldLabel } from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@school-os/ui/components/select";
import { statusIcon } from "@school-os/ui/lib/icons";
import { cn } from "@school-os/ui/lib/utils";
import { useAddStep, useChangeStep, useDeleteStep, useMoveProject, useUndoStep } from "../hooks.ts";
import { nameOf, personName, stepDay } from "../labels.ts";

/** The panel's id, so the question about waiting can give the keyboard back to it. */
export const NEXT_UP = "project-next-up";
const menuId = (stepId: string) => `step-menu-${stepId}`;
const titleId = (stepId: string) => `step-title-${stepId}`;

type Flash = {
  text: string;
  undoId?: string | undefined;
  /** What gets the keyboard, when the control that was pressed is gone. */
  focus?: "undo" | { id: string };
};

/** What happens next on a project, and its steps: what to do, who does it and by which day (issue 842). */
export function ProjectSteps({
  project: p,
  staff,
  left,
  meId,
  today,
  editable,
  asking,
  onWait,
}: {
  project: Project;
  staff: Person[];
  left: readonly string[] | undefined;
  meId: PersonId;
  today: string;
  editable: boolean;
  /** A question is open above, so its button is the main one. */
  asking: boolean;
  onWait: () => void;
}) {
  const { t, i18n } = useTranslation();
  const add = useAddStep();
  const change = useChangeStep();
  const remove = useDeleteStep();
  const undo = useUndoStep();
  const move = useMoveProject();
  const calls = [add, change, remove, undo, move];
  const busy = calls.some((c) => c.isPending);
  const failed = calls.find((c) => c.isError);
  const [flash, setFlash] = useState<Flash>();
  /** The step whose form is open, as it was then. */
  const [changing, setChanging] = useState<ProjectStep>();
  const [added, setAdded] = useState(0);
  const undoButton = useRef<HTMLButtonElement>(null);
  const heading = useId();

  useEffect(() => {
    if (!flash?.focus) return undefined;
    const target = flash.focus;
    // A frame later: a menu that closed gives the keyboard back to its button first.
    const frame = requestAnimationFrame(() =>
      (target === "undo" ? undoButton.current : document.getElementById(target.id))?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, [flash]);

  const next = nextStepOf(p);
  const open = editable && p.stage !== "done";
  const onIt = p.ownerId === meId || p.helperIds.includes(meId);
  const who = (id: string) =>
    id === meId
      ? t("projects.steps.you")
      : nameOf(staff, id, i18n.language) || t("projects.steps.former");
  const facts = (s: ProjectStep) =>
    [
      s.personId ? who(s.personId) : !s.done && t("projects.steps.nobody"),
      s.dueOn &&
        !s.done &&
        t(s.dueOn < today ? "projects.steps.wasDue" : "projects.steps.by", {
          day: stepDay(s.dueOn, today, i18n.language),
        }),
    ].filter(Boolean);

  /** Clears what the last press said, then runs one change at a time. */
  const run = (work: () => void) => {
    if (busy) return;
    for (const c of calls) c.reset();
    setFlash(undefined);
    work();
  };
  const tick = (s: ProjectStep, done: boolean, focus?: "undo") =>
    run(() =>
      change.mutate(
        { id: p.id, stepId: s.id, done },
        {
          onSuccess: ({ project, undoId }) =>
            setFlash({
              text: done
                ? t("projects.steps.ticked", { step: s.title })
                : saved(
                    t("projects.steps.unticked", { step: s.title }),
                    undefined,
                    // As saved: a step of someone who left is nobody's once it is open again.
                    project.steps.find((x) => x.id === s.id)?.personId,
                  ),
              undoId,
              ...(focus && { focus }),
            }),
        },
      ),
    );
  const moveStep = (s: ProjectStep, position: number) =>
    run(() =>
      change.mutate(
        { id: p.id, stepId: s.id, position },
        {
          onSuccess: ({ undoId }) =>
            setFlash({
              text: t("projects.steps.moved", {
                step: s.title,
                position: position + 1,
                total: p.steps.length,
              }),
              undoId,
              focus: { id: menuId(s.id) },
            }),
        },
      ),
    );
  /** "Dana gets a notice", when a step went to someone else. */
  const saved = (said: string, before: string | undefined, after: string | undefined) =>
    after && after !== meId && after !== before
      ? t("projects.steps.given", { said, name: who(after) })
      : said;
  const moveTo = (stage: "doing" | "done") => run(() => move.mutate({ id: p.id, stage }));

  const panel: { meta: ReactNode; text: ReactNode; action?: [string, () => void] } =
    p.stage === "done"
      ? {
          meta: t("projects.steps.projectIs"),
          text: t("projects.stage.done"),
          action: [t("projects.steps.openAgain"), () => moveTo("doing")],
        }
      : p.stage === "waiting"
        ? {
            meta: t("projects.steps.waitingFor"),
            text: <bdi>{p.waitingOn}</bdi>,
            action: [t("projects.steps.answered"), () => moveTo("doing")],
          }
        : !next
          ? p.steps.length
            ? {
                meta: t("projects.steps.allDone"),
                text: t("projects.steps.isItFinished"),
                action: [t("projects.steps.finish"), () => moveTo("done")],
              }
            : {
                meta: t(p.stage === "idea" ? "projects.steps.notStarted" : "projects.steps.none"),
                text: open ? t("projects.steps.addFirst") : null,
              }
          : p.stage === "idea"
            ? {
                meta: t("projects.steps.notStarted"),
                text: <bdi>{next.title}</bdi>,
                action: [t("projects.steps.start"), () => moveTo("doing")],
              }
            : {
                meta: [t("projects.nextStep"), ...facts(next)].join(" · "),
                text: <bdi>{next.title}</bdi>,
                action: [t("projects.steps.markDone"), () => tick(next, true, "undo")],
              };

  return (
    <>
      <div
        className={cn(
          "sticky top-2 z-10 flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3 shadow-xs",
          !flash?.text && !failed && "sr-only",
        )}
      >
        {/* Here, so a press far down a long list doesn't fail out of sight. */}
        {failed && (
          <ErrorText>
            {t(
              failed === undo && errorKind(undo.error) === "conflict"
                ? "projects.steps.undoLate"
                : "projects.notSaved",
            )}
          </ErrorText>
        )}
        {flash?.text && <statusIcon.done aria-hidden="true" className="size-4 shrink-0" />}
        <output className="min-w-0 flex-1 wrap-break-word">{flash?.text}</output>
        {flash?.undoId && (
          <Button
            ref={undoButton}
            variant="outline"
            size="sm"
            className="max-sm:min-h-11"
            onClick={() => {
              const { undoId } = flash;
              if (undoId)
                run(() =>
                  undo.mutate(
                    { id: p.id, undoId },
                    {
                      onSuccess: () =>
                        setFlash({ text: t("projects.steps.undone"), focus: { id: NEXT_UP } }),
                    },
                  ),
                );
            }}
          >
            {t("projects.steps.undo")}
          </Button>
        )}
      </div>
      <div
        id={NEXT_UP}
        tabIndex={-1}
        className="flex flex-wrap items-center gap-3 rounded-xl border bg-muted p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="flex min-w-40 flex-1 flex-col gap-0.5">
          <p className="text-muted-foreground">{panel.meta}</p>
          {panel.text && (
            <p className="font-heading text-lg font-bold wrap-anywhere">{panel.text}</p>
          )}
        </div>
        {editable && panel.action && (
          <Button
            variant={asking || p.stage === "done" ? "outline" : "default"}
            className="max-sm:min-h-11"
            loading={move.isPending}
            onClick={panel.action[1]}
          >
            {panel.action[0]}
          </Button>
        )}
      </div>
      <section aria-labelledby={heading} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id={heading} className="font-heading font-bold">
            {t("projects.steps.title")}
          </h3>
          {editable && p.stage === "doing" && next && !asking && (
            <Button variant="link" className="px-0 max-sm:min-h-11" onClick={onWait}>
              {t("projects.steps.waitFor")}
            </Button>
          )}
        </div>
        {p.steps.length > 0 && (
          <ol className="flex flex-col divide-y rounded-xl border bg-card">
            {p.steps.map((s, i) =>
              changing?.id === s.id && open ? (
                <li key={s.id} className="p-3">
                  <StepForm
                    step={s}
                    staff={staff}
                    left={left}
                    meId={meId}
                    busy={busy}
                    submit={t("projects.save")}
                    onCancel={() => {
                      setChanging(undefined);
                      setFlash({ text: "", focus: { id: menuId(s.id) } });
                    }}
                    onSubmit={({ title, personId, dueOn }) =>
                      run(() =>
                        change.mutate(
                          {
                            id: p.id,
                            stepId: s.id,
                            // Only what they changed since the form opened, so a colleague's change
                            // meanwhile stays, also once it has loaded here.
                            ...(title !== changing.title && { title }),
                            ...(personId !== (changing.personId ?? "") && {
                              personId: personId ? PersonId.parse(personId) : null,
                            }),
                            ...(dueOn !== (changing.dueOn ?? "") && { dueOn: dueOn || null }),
                          },
                          {
                            onSuccess: ({ undoId }) => {
                              setChanging(undefined);
                              setFlash({
                                // Nobody hears of a step that is done already.
                                text: saved(
                                  t("projects.steps.changed"),
                                  changing.personId,
                                  s.done ? undefined : personId,
                                ),
                                undoId,
                                focus: undoId ? "undo" : { id: menuId(s.id) },
                              });
                            },
                          },
                        ),
                      )
                    }
                  />
                </li>
              ) : (
                <Step
                  key={s.id}
                  step={s}
                  // Ticked at once, before the server answers.
                  done={
                    change.isPending && change.variables.stepId === s.id
                      ? (change.variables.done ?? s.done)
                      : s.done
                  }
                  facts={facts(s).join(" · ")}
                  late={!s.done && p.stage !== "done" && !!s.dueOn && s.dueOn < today}
                  onTick={open ? (done) => tick(s, done) : undefined}
                  menu={
                    open && (
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          id={menuId(s.id)}
                          className={buttonVariants({
                            variant: "ghost",
                            size: "icon-sm",
                            className: "text-muted-foreground max-sm:size-11",
                          })}
                          aria-label={t("projects.steps.more", { step: s.title })}
                        >
                          <EllipsisIcon aria-hidden="true" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            onClick={() => {
                              setChanging(s);
                              setFlash({ text: "", focus: { id: titleId(s.id) } });
                            }}
                          >
                            {t("projects.steps.change")}
                          </DropdownMenuItem>
                          {i > 0 && (
                            <DropdownMenuItem onClick={() => moveStep(s, i - 1)}>
                              {t("projects.steps.up")}
                            </DropdownMenuItem>
                          )}
                          {i < p.steps.length - 1 && (
                            <DropdownMenuItem onClick={() => moveStep(s, i + 1)}>
                              {t("projects.steps.down")}
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem
                            onClick={() =>
                              run(() =>
                                remove.mutate(
                                  { id: p.id, stepId: s.id },
                                  {
                                    onSuccess: ({ undoId }) =>
                                      setFlash({
                                        text: t("projects.steps.deleted", { step: s.title }),
                                        undoId,
                                        focus: "undo",
                                      }),
                                  },
                                ),
                              )
                            }
                          >
                            {t("projects.steps.delete")}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )
                  }
                />
              ),
            )}
          </ol>
        )}
        {open && (
          <StepForm
            // A cleared form after each step added.
            key={added}
            staff={staff}
            left={left}
            meId={meId}
            // Whoever isn't on the project joins it only by choosing themselves.
            personId={onIt ? meId : ""}
            busy={busy}
            submit={t("projects.steps.add")}
            onSubmit={({ title, personId, dueOn }) =>
              run(() =>
                add.mutate(
                  {
                    id: p.id,
                    title,
                    ...(personId && { personId: PersonId.parse(personId) }),
                    ...(dueOn && { dueOn }),
                  },
                  {
                    onSuccess: ({ undoId }) => {
                      setAdded((n) => n + 1);
                      setFlash({
                        text: saved(t("projects.steps.added"), undefined, personId),
                        undoId,
                        focus: { id: titleId("new") },
                      });
                    },
                  },
                ),
              )
            }
          />
        )}
      </section>
    </>
  );
}

function Step({
  step: s,
  done,
  facts,
  late,
  menu,
  onTick,
}: {
  step: ProjectStep;
  done: boolean;
  facts: string;
  late: boolean;
  menu: ReactNode;
  /** Left out for whoever may only read. */
  onTick: ((done: boolean) => void) | undefined;
}) {
  const { t } = useTranslation();
  return (
    <li className="flex min-h-11 items-center gap-1 pe-1">
      <label className="flex min-w-0 flex-1 items-center gap-3 p-3">
        <Checkbox checked={done} disabled={!onTick} onCheckedChange={(c) => onTick?.(c)} />
        <span className="flex min-w-0 flex-1 flex-col wrap-anywhere">
          <span dir="auto" className={cn("font-medium", done && "text-muted-foreground")}>
            {s.title}
          </span>
          <span className="text-muted-foreground">{facts}</span>
        </span>
        {late && <Badge variant="destructive">{t("projects.steps.late")}</Badge>}
      </label>
      {menu}
    </li>
  );
}

type StepInput = { title: string; personId: string; dueOn: string };

/** What to do, who does it and by which day: for a new step, or for changing `step` in its place. */
function StepForm({
  step,
  staff,
  left,
  meId,
  personId = "",
  busy,
  submit,
  onSubmit,
  onCancel,
}: {
  step?: ProjectStep;
  staff: Person[];
  left: readonly string[] | undefined;
  meId: PersonId;
  personId?: string;
  busy: boolean;
  submit: string;
  onSubmit: (input: StepInput) => void;
  onCancel?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [form, setForm] = useState<StepInput>({
    title: step?.title ?? "",
    personId: step ? (step.personId ?? "") : personId,
    dueOn: step?.dueOn ?? "",
  });
  const id = step?.id ?? "new";
  const people = [
    { value: "", label: t("projects.steps.nobody") },
    ...staff
      .filter((s) => !left?.includes(s.id) || s.id === step?.personId)
      .toSorted((a, b) => Number(b.id === meId) - Number(a.id === meId))
      .map((s) => ({
        value: s.id,
        label: s.id === meId ? t("projects.steps.you") : personName(s, i18n.language),
      })),
  ];
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (!busy && form.title.trim()) onSubmit({ ...form, title: form.title.trim() });
      }}
    >
      <Field>
        <FieldLabel htmlFor={titleId(id)}>
          {t(step ? "projects.steps.what" : "projects.steps.addLabel")}
        </FieldLabel>
        <Input
          id={titleId(id)}
          className="max-sm:h-11"
          required
          maxLength={200}
          autoComplete="off"
          placeholder={t("projects.steps.placeholder")}
          value={form.title}
          onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
        />
      </Field>
      <div className="flex flex-wrap items-end gap-3">
        <Field className="w-auto min-w-40 flex-1">
          <FieldLabel htmlFor={`step-who-${id}`}>{t("projects.steps.who")}</FieldLabel>
          <Select
            items={people}
            value={form.personId}
            onValueChange={(v) => setForm((f) => ({ ...f, personId: v ?? "" }))}
          >
            <SelectTrigger id={`step-who-${id}`} className="w-full max-sm:h-11!">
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
        <Field className="w-auto">
          <FieldLabel htmlFor={`step-day-${id}`}>
            {t("projects.steps.day")}{" "}
            <span className="font-normal text-muted-foreground">{t("projects.optional")}</span>
          </FieldLabel>
          <Input
            id={`step-day-${id}`}
            type="date"
            className="w-auto max-sm:h-11"
            value={form.dueOn}
            onChange={(e) => setForm((f) => ({ ...f, dueOn: e.target.value }))}
          />
        </Field>
        <div className="flex gap-2">
          <Button type="submit" variant="outline" className="max-sm:min-h-11" loading={busy}>
            {submit}
          </Button>
          {onCancel && (
            <Button type="button" variant="ghost" className="max-sm:min-h-11" onClick={onCancel}>
              {t("projects.cancel")}
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
