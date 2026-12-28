import { errorKind, hasRole, holds, nextStepOf, type Project } from "@school-os/contract";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import { Page, PageHeader, PageSection } from "@school-os/ui/components/page";
import { QueryError } from "@school-os/ui/components/query-error";
import { Skeleton } from "@school-os/ui/components/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@school-os/ui/components/toggle-group";
import { listOrder, type PendingMove } from "../board.ts";
import { ChangeLog } from "../components/change-log.tsx";
import { Board } from "../components/project-board.tsx";
import { ProjectCard, type CardProps } from "../components/project-card.tsx";
import { NewProjectSheet } from "../components/project-forms.tsx";
import { useMe, useProjects } from "../hooks.ts";
import { ProjectSheet } from "./project-sheet.tsx";

/**
 * Staff projects (#31): what stage each is in, who owns it, its steps and who it waits on.
 * A board (a column per stage, cards dragged by handle or keyboard) or a list sorted by due date;
 * the list is the default on a phone. Every card also has a "…" menu to move it.
 */
export function ProjectsPage({ initialProject }: { initialProject?: string | undefined }) {
  const { t } = useTranslation();
  const me = useMe();
  const data = useProjects();
  const [mine, setMine] = useState(false);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState(initialProject);
  const [pending, setPending] = useState<PendingMove>();
  const [view, setView] = useState<"board" | "list">(() =>
    window.matchMedia("(min-width: 64rem)").matches ? "board" : "list",
  );

  if (!me.data)
    return me.isError ? (
      <QueryError kind={errorKind(me.error)} onRetry={me.refetch} />
    ) : (
      <Skeleton className="h-40" />
    );
  const { person, today } = me.data;
  if (!hasRole(person, "teacher") && !hasRole(person, "admin"))
    return (
      <Page width="narrow">
        <PageHeader title={t("projects.title")} />
        <p className="text-muted-foreground">{t("projects.notAllowed")}</p>
      </Page>
    );

  const staff = data.data?.staff ?? [];
  const all = data.data?.projects ?? [];
  const isMine = (p: Project) => p.ownerId === person.id || p.helperIds.includes(person.id);
  const shown = mine ? all.filter(isMine) : all;
  const open = all.find((p) => p.id === openId);
  // The same words whether it was deleted or closed to them, so a link never tells which.
  const cannotOpen = !!openId && openId === initialProject && data.isSuccess && !open;
  const canEdit = (p: Project) => isMine(p) || holds(person, "manageProjects");
  const show = (id?: string, move?: PendingMove) => {
    setPending(move);
    setOpenId(id);
  };
  const card = (p: Project, extra: Partial<CardProps> = {}) => (
    <ProjectCard
      project={p}
      owner={staff.find((s) => s.id === p.ownerId)}
      doer={staff.find((s) => s.id === nextStepOf(p)?.personId)}
      today={today}
      editable={canEdit(p)}
      onOpen={() => show(p.id)}
      onAsk={(stage, position) => show(p.id, { stage, position })}
      {...extra}
    />
  );
  const empty = (
    <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
      {t("projects.empty")}
    </p>
  );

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
      <div className="mb-6 flex flex-wrap items-center gap-3">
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
          onValueChange={(v: string[]) => v[0] && setView(v[0] === "board" ? "board" : "list")}
          variant="outline"
          size="sm"
        >
          <ToggleGroupItem value="list">{t("projects.list")}</ToggleGroupItem>
          <ToggleGroupItem value="board">{t("projects.board")}</ToggleGroupItem>
        </ToggleGroup>
        {view === "board" && (
          <p className="text-sm text-muted-foreground pointer-coarse:hidden">
            {t("projects.dragHint")}
          </p>
        )}
      </div>

      {cannotOpen && (
        <output className="mb-6 block max-w-2xl rounded-xl border bg-muted p-4 text-sm">
          {t("projects.cannotOpen")}
        </output>
      )}

      {!data.data ? (
        data.isError ? (
          <QueryError kind={errorKind(data.error)} onRetry={data.refetch} />
        ) : (
          <div aria-busy="true" className="flex flex-col gap-3">
            {[1, 2, 3].map((n) => (
              <Skeleton key={n} className="h-24 max-w-2xl" />
            ))}
          </div>
        )
      ) : view === "list" ? (
        shown.length === 0 ? (
          empty
        ) : (
          <ul className="flex max-w-2xl flex-col gap-3">
            {[...shown].sort(listOrder).map((p) => (
              <li key={p.id}>{card(p, { showStage: true })}</li>
            ))}
          </ul>
        )
      ) : (
        <Board all={all} shown={shown} card={card} empty={empty} canEdit={canEdit} onAsk={show} />
      )}

      {data.data && data.data.log.length > 0 && (
        <PageSection title={t("projects.log")} className="mt-10 max-w-2xl">
          <ChangeLog log={data.data.log.slice(0, 10)} staff={staff} />
        </PageSection>
      )}

      <ProjectSheet
        project={open}
        staff={staff}
        left={data.data?.left}
        meId={person.id}
        today={today}
        log={data.data?.log.filter((e) => e.subjectId === open?.id) ?? []}
        editable={open ? canEdit(open) : false}
        deletable={!!open && (open.ownerId === person.id || holds(person, "manageProjects"))}
        pending={pending}
        onAsk={setPending}
        onClose={() => show(undefined)}
      />
      <NewProjectSheet
        open={creating}
        onClose={() => setCreating(false)}
        ownerId={person.id}
        onCreated={(id) => show(id)}
      />
    </Page>
  );
}
