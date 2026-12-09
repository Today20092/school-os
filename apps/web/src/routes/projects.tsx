import {
  isStale,
  type AuditEntry,
  type Person,
  type Project,
  type ProjectStage,
} from "@workspace/contract"
import { createFileRoute } from "@tanstack/react-router"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import * as z from "zod"
import { Badge } from "@workspace/ui/components/badge"
import { Button, buttonVariants } from "@workspace/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu"
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@workspace/ui/components/field"
import { Input } from "@workspace/ui/components/input"
import { Page, PageHeader, PageSection } from "@workspace/ui/components/page"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet"
import { Textarea } from "@workspace/ui/components/textarea"
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@workspace/ui/components/toggle-group"
import { ChevronDownIcon, PlusIcon } from "lucide-react"

import { personName, relativeDay, shortDate, time } from "@/lib/format"
import { ListSkeleton } from "@/modules/core/list-skeleton"
import {
  useCommentProject,
  useCreateProject,
  useDeleteProject,
  useMe,
  useMoveProject,
  useProjects,
} from "@/modules/hooks"

export const Route = createFileRoute("/projects")({
  validateSearch: z.object({ project: z.string().optional() }),
  component: Projects,
})

const STAGES: ProjectStage[] = ["idea", "doing", "waiting", "done"]

/**
 * Staff projects (#31): what stage each is in, who owns it, the next step.
 * A board (a column per stage) or a list sorted by due date; the list is the
 * default on a phone. Cards move with a "Move to…" menu, which works by
 * keyboard and screen reader (no dragging).
 */
function Projects() {
  const { t } = useTranslation()
  const me = useMe()
  const data = useProjects()
  const navigate = Route.useNavigate()
  const { project: openId } = Route.useSearch()
  const [mine, setMine] = useState(false)
  const [creating, setCreating] = useState(false)
  const [pending, setPending] = useState<ProjectStage>()
  const [view, setView] = useState<"board" | "list">(() =>
    window.matchMedia("(min-width: 64rem)").matches ? "board" : "list"
  )

  if (me.person.role !== "teacher" && me.person.role !== "admin")
    return (
      <Page width="narrow">
        <PageHeader title={t("projects.title")} />
        <p className="text-muted-foreground">{t("projects.notAllowed")}</p>
      </Page>
    )

  const staff = data.data?.staff ?? []
  const all = data.data?.projects ?? []
  const shown = mine
    ? all.filter(
        (p) => p.ownerId === me.person.id || p.helperIds.includes(me.person.id)
      )
    : all
  const open = all.find((p) => p.id === openId)
  const show = (id?: string, stage?: ProjectStage) => {
    setPending(stage)
    void navigate({ search: { project: id } })
  }
  const card = (p: Project, showStage = false) => (
    <ProjectCard
      project={p}
      owner={staff.find((s) => s.id === p.ownerId)}
      today={me.today}
      editable={canEdit(p)}
      showStage={showStage}
      onOpen={() => show(p.id)}
      onMove={(to) => show(p.id, to)}
    />
  )
  const byDue = (a: Project, b: Project) =>
    (a.dueOn ?? "9999").localeCompare(b.dueOn ?? "9999")
  const canEdit = (p: Project) =>
    p.ownerId === me.person.id ||
    p.helperIds.includes(me.person.id) ||
    me.person.permissions.includes("principal")

  return (
    <Page>
      <PageHeader
        title={t("projects.title")}
        description={t("projects.description")}
        actions={
          <Button onClick={() => setCreating(true)}>
            <PlusIcon data-icon="inline-start" />
            {t("projects.new")}
          </Button>
        }
      />
      <div className="mb-6 flex flex-wrap gap-3">
        <ToggleGroup
          aria-label={t("projects.show")}
          value={[mine ? "mine" : "all"]}
          onValueChange={(v: string[]) => v[0] && setMine(v[0] === "mine")}
          variant="outline"
          size="sm"
        >
          <ToggleGroupItem value="all">{t("projects.all")}</ToggleGroupItem>
          <ToggleGroupItem value="mine">{t("projects.mine")}</ToggleGroupItem>
        </ToggleGroup>
        <ToggleGroup
          aria-label={t("projects.view")}
          value={[view]}
          onValueChange={(v: string[]) =>
            v[0] && setView(v[0] as "board" | "list")
          }
          variant="outline"
          size="sm"
        >
          <ToggleGroupItem value="list">{t("projects.list")}</ToggleGroupItem>
          <ToggleGroupItem value="board">{t("projects.board")}</ToggleGroupItem>
        </ToggleGroup>
      </div>

      {!data.data ? (
        <ListSkeleton rows={4} />
      ) : view === "list" ? (
        shown.length === 0 ? (
          <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
            {t("projects.empty")}
          </p>
        ) : (
          <ul className="flex max-w-2xl flex-col gap-3">
            {[...shown]
              .sort(
                (a, b) =>
                  Number(a.stage === "done") - Number(b.stage === "done") ||
                  byDue(a, b)
              )
              .map((p) => (
                <li key={p.id}>{card(p, true)}</li>
              ))}
          </ul>
        )
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-4">
          {STAGES.map((stage) => {
            const list = shown.filter((p) => p.stage === stage).sort(byDue)
            return (
              <section
                key={stage}
                aria-labelledby={`stage-${stage}`}
                className="flex flex-col gap-3"
              >
                <h2
                  id={`stage-${stage}`}
                  className="flex items-center gap-2 font-heading font-semibold"
                >
                  {t(`projects.stage.${stage}`)}
                  <span className="text-sm font-normal text-muted-foreground tabular-nums">
                    {list.length}
                  </span>
                </h2>
                {list.length === 0 ? (
                  <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
                    {t("projects.empty")}
                  </p>
                ) : (
                  <ul className="flex flex-col gap-3">
                    {list.map((p) => (
                      <li key={p.id}>{card(p)}</li>
                    ))}
                  </ul>
                )}
              </section>
            )
          })}
        </div>
      )}

      {data.data && data.data.log.length > 0 && (
        <PageSection title={t("projects.log")} className="mt-10 max-w-2xl">
          <ChangeLog log={data.data.log.slice(0, 10)} staff={staff} />
        </PageSection>
      )}

      <ProjectSheet
        project={open}
        staff={staff}
        log={data.data?.log.filter((e) => e.subjectId === open?.id) ?? []}
        editable={open ? canEdit(open) : false}
        deletable={
          !!open &&
          (open.ownerId === me.person.id ||
            me.person.permissions.includes("principal"))
        }
        pending={pending}
        onClose={() => show(undefined)}
      />
      <NewProjectSheet
        open={creating}
        onClose={() => setCreating(false)}
        ownerId={me.person.id}
        onCreated={(id) => show(id)}
      />
    </Page>
  )
}

function ChangeLog({ log, staff }: { log: AuditEntry[]; staff: Person[] }) {
  const { t } = useTranslation()
  const name = (id: string) => {
    const s = staff.find((x) => x.id === id)
    return s ? personName(s) : ""
  }
  return (
    <ol className="flex flex-col divide-y rounded-xl border bg-card text-sm">
      {log.map((e) => (
        <li
          key={e.id}
          className="flex flex-col gap-1 p-3 sm:flex-row sm:justify-between sm:gap-3"
        >
          <span>
            {e.action === "project.moved"
              ? t("projects.logMoved", {
                  who: name(e.actorId),
                  title: e.title,
                  from: t(`projects.stage.${e.from}`),
                  to: t(`projects.stage.${e.to}`),
                })
              : e.action === "project.deleted"
                ? t("projects.logDeleted", {
                    who: name(e.actorId),
                    title: e.title,
                  })
                : null}
          </span>
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {shortDate(e.at)} {time(e.at)}
          </span>
        </li>
      ))}
    </ol>
  )
}

function ProjectCard({
  project: p,
  owner,
  today,
  editable,
  showStage,
  onOpen,
  onMove,
}: {
  project: Project
  owner?: Person
  today: string
  editable: boolean
  showStage: boolean
  onOpen: () => void
  onMove: (to: ProjectStage) => void
}) {
  const { t } = useTranslation()
  const move = useMoveProject()
  // Moves that need nothing more happen at once; the others open the project to ask.
  const moveTo = (to: ProjectStage) =>
    (to === "doing" && !p.nextStep) || to === "waiting"
      ? onMove(to)
      : move.mutate({ id: p.id, stage: to })
  return (
    <article className="flex flex-col gap-2 rounded-xl border bg-card p-3">
      <button
        type="button"
        onClick={onOpen}
        className="text-start font-medium hover:underline focus-visible:underline"
      >
        {p.title}
      </button>
      {p.stage === "waiting" && p.waitingOn ? (
        <p className="text-sm">
          {t("projects.waitingOn", { who: p.waitingOn })}
        </p>
      ) : (
        p.stage === "doing" &&
        p.nextStep && (
          <p className="text-sm">{t("projects.next", { step: p.nextStep })}</p>
        )
      )}
      <p className="text-sm text-muted-foreground">
        {owner ? personName(owner) : ""}
        {p.dueOn &&
          ` · ${t("projects.due", { day: relativeDay(p.dueOn, today) })}`}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {showStage && (
          <Badge variant="outline">{t(`projects.stage.${p.stage}`)}</Badge>
        )}
        {isStale(p, today) && (
          <Badge variant="warning">{t("projects.stale")}</Badge>
        )}
        {editable && (
          <DropdownMenu>
            <DropdownMenuTrigger
              className={buttonVariants({
                variant: "outline",
                size: "sm",
                className: "ms-auto",
              })}
              aria-label={t("projects.moveLabel", { title: p.title })}
            >
              {t("projects.moveTo")}
              <ChevronDownIcon data-icon="inline-end" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t("projects.moveTo")}</DropdownMenuLabel>
                {STAGES.filter((s) => s !== p.stage).map((s) => (
                  <DropdownMenuItem key={s} onClick={() => moveTo(s)}>
                    {t(`projects.stage.${s}`)}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {move.isError && (
        <p role="alert" className="text-sm text-destructive">
          {t("projects.notSaved")}
        </p>
      )}
    </article>
  )
}

function ProjectSheet({
  project: p,
  staff,
  log,
  editable,
  deletable,
  pending,
  onClose,
}: {
  project?: Project
  staff: Person[]
  log: AuditEntry[]
  editable: boolean
  deletable: boolean
  pending?: ProjectStage
  onClose: () => void
}) {
  const { t } = useTranslation()
  const move = useMoveProject()
  const remove = useDeleteProject()
  const [confirming, setConfirming] = useState(false)
  const comment = useCommentProject()
  const [detail, setDetail] = useState("")
  const [note, setNote] = useState("")
  const name = (id: string) => {
    const s = staff.find((x) => x.id === id)
    return s ? personName(s) : ""
  }
  const asking =
    p && editable && pending && pending !== p.stage ? pending : undefined

  return (
    <Sheet
      open={!!p}
      onOpenChange={(o) => {
        if (o) return
        setConfirming(false)
        onClose()
      }}
    >
      <SheetContent className="overflow-y-auto">
        {p && (
          <>
            <SheetHeader>
              <SheetTitle>{p.title}</SheetTitle>
              <SheetDescription>
                {t(`projects.stage.${p.stage}`)} ·{" "}
                {t("projects.owner", { name: name(p.ownerId) })}
              </SheetDescription>
            </SheetHeader>
            <div className="flex flex-col gap-5 px-4 pb-6 text-sm">
              {asking && (
                <form
                  className="flex flex-col gap-3 rounded-xl border p-3"
                  onSubmit={(e) => {
                    e.preventDefault()
                    move.mutate(
                      {
                        id: p.id,
                        stage: asking,
                        ...(asking === "waiting"
                          ? { waitingOn: detail }
                          : { nextStep: detail }),
                      },
                      {
                        onSuccess: () => {
                          setDetail("")
                          onClose()
                        },
                      }
                    )
                  }}
                >
                  <Field>
                    <FieldLabel htmlFor="move-detail">
                      {asking === "waiting"
                        ? t("projects.askWaiting")
                        : t("projects.askNext")}
                    </FieldLabel>
                    <Input
                      id="move-detail"
                      required
                      autoFocus
                      value={detail}
                      onChange={(e) => setDetail(e.target.value)}
                    />
                  </Field>
                  {move.isError && (
                    <p role="alert" className="text-destructive">
                      {t("projects.notSaved")}
                    </p>
                  )}
                  <Button type="submit" disabled={move.isPending}>
                    {t("projects.moveButton", {
                      stage: t(`projects.stage.${asking}`),
                    })}
                  </Button>
                </form>
              )}
              {p.description && <p dir="auto">{p.description}</p>}
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
                {p.stage === "doing" && p.nextStep && (
                  <>
                    <dt className="text-muted-foreground">
                      {t("projects.nextStep")}
                    </dt>
                    <dd dir="auto">{p.nextStep}</dd>
                  </>
                )}
                {p.stage === "waiting" && p.waitingOn && (
                  <>
                    <dt className="text-muted-foreground">
                      {t("projects.waitingOnLabel")}
                    </dt>
                    <dd dir="auto">{p.waitingOn}</dd>
                  </>
                )}
                {p.helperIds.length > 0 && (
                  <>
                    <dt className="text-muted-foreground">
                      {t("projects.helpers")}
                    </dt>
                    <dd>{p.helperIds.map(name).join(", ")}</dd>
                  </>
                )}
                {p.dueOn && (
                  <>
                    <dt className="text-muted-foreground">
                      {t("projects.dueLabel")}
                    </dt>
                    <dd>{shortDate(p.dueOn)}</dd>
                  </>
                )}
              </dl>
              {p.links.length > 0 && (
                <ul className="flex flex-col gap-1">
                  {p.links.map((l) => (
                    <li key={l.url}>
                      <a
                        href={l.url}
                        target="_blank"
                        rel="noreferrer"
                        className="underline"
                      >
                        {l.label}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
              <section
                aria-labelledby="comments"
                className="flex flex-col gap-3"
              >
                <h3 id="comments" className="font-heading font-semibold">
                  {t("projects.comments")}
                </h3>
                {p.comments.length === 0 && (
                  <p className="text-muted-foreground">
                    {t("projects.noComments")}
                  </p>
                )}
                <ul className="flex flex-col gap-3">
                  {p.comments.map((c, i) => (
                    <li key={i} className="flex flex-col gap-0.5">
                      <span className="text-muted-foreground">
                        {name(c.authorId)} · {shortDate(c.at.slice(0, 10))}
                      </span>
                      <span dir="auto">{c.body}</span>
                    </li>
                  ))}
                </ul>
                <form
                  className="flex flex-col gap-2"
                  onSubmit={(e) => {
                    e.preventDefault()
                    comment.mutate(
                      { id: p.id, body: note },
                      { onSuccess: () => setNote("") }
                    )
                  }}
                >
                  <FieldLabel htmlFor="project-comment" className="sr-only">
                    {t("projects.addComment")}
                  </FieldLabel>
                  <Textarea
                    id="project-comment"
                    rows={2}
                    required
                    placeholder={t("projects.addComment")}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                  {comment.isError && (
                    <p role="alert" className="text-destructive">
                      {t("projects.notSaved")}
                    </p>
                  )}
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
                <section
                  aria-labelledby="project-history"
                  className="flex flex-col gap-2"
                >
                  <h3
                    id="project-history"
                    className="font-heading font-semibold"
                  >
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
                          variant="destructive"
                          disabled={remove.isPending}
                          onClick={() =>
                            remove.mutate(
                              { id: p.id },
                              {
                                onSuccess: () => {
                                  setConfirming(false)
                                  onClose()
                                },
                              }
                            )
                          }
                        >
                          {t("projects.deleteYes")}
                        </Button>
                        <Button
                          variant="outline"
                          onClick={() => setConfirming(false)}
                        >
                          {t("projects.keep")}
                        </Button>
                      </div>
                      {remove.isError && (
                        <p role="alert" className="text-destructive">
                          {t("projects.notSaved")}
                        </p>
                      )}
                    </>
                  ) : (
                    <Button
                      variant="outline"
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
        )}
      </SheetContent>
    </Sheet>
  )
}

function NewProjectSheet({
  open,
  ownerId,
  onClose,
  onCreated,
}: {
  open: boolean
  ownerId: string
  onClose: () => void
  onCreated: (id: string) => void
}) {
  const { t } = useTranslation()
  const create = useCreateProject()
  const empty = { title: "", description: "", nextStep: "", dueOn: "" }
  const [form, setForm] = useState(empty)
  const set =
    (key: keyof typeof empty) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setForm((f) => ({ ...f, [key]: e.target.value }))

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent>
        <form
          className="flex h-full flex-col"
          onSubmit={(e) => {
            e.preventDefault()
            // shortcut: the creator owns the project; choosing another owner and helpers comes with editing.
            create.mutate(
              { ...form, ownerId },
              {
                onSuccess: (p) => {
                  setForm(empty)
                  onClose()
                  onCreated(p.id)
                },
              }
            )
          }}
        >
          <SheetHeader>
            <SheetTitle>{t("projects.new")}</SheetTitle>
            <SheetDescription>{t("projects.noStudents")}</SheetDescription>
          </SheetHeader>
          <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-4">
            <Field>
              <FieldLabel htmlFor="np-title">
                {t("projects.titleLabel")}
              </FieldLabel>
              <Input
                id="np-title"
                required
                value={form.title}
                onChange={set("title")}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="np-desc">
                {t("projects.descriptionLabel")}
              </FieldLabel>
              <Textarea
                id="np-desc"
                rows={3}
                value={form.description}
                onChange={set("description")}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="np-next">
                {t("projects.nextStep")}
              </FieldLabel>
              <Input
                id="np-next"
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
                value={form.dueOn}
                onChange={set("dueOn")}
              />
              <FieldDescription>{t("projects.dueHelp")}</FieldDescription>
            </Field>
            {create.isError && (
              <p role="alert" className="text-sm text-destructive">
                {t("projects.notSaved")}
              </p>
            )}
          </div>
          <SheetFooter>
            <Button type="submit" disabled={create.isPending}>
              {t("projects.add")}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  )
}
