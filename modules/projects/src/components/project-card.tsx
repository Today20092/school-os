import { EllipsisIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  isStale,
  nextStepOf,
  type Person,
  type Project,
  type ProjectStage,
} from "@school-os/contract";
import { Avatar, AvatarFallback } from "@school-os/ui/components/avatar";
import { Badge } from "@school-os/ui/components/badge";
import { buttonVariants } from "@school-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@school-os/ui/components/dropdown-menu";
import { ErrorText } from "@school-os/ui/components/error-text";
import { eventKindIcon } from "@school-os/ui/lib/icons";
import { needsDetail } from "../board.ts";
import { useMoveProject } from "../hooks.ts";
import { personName, relativeDay, shortDate, STAGES } from "../labels.ts";
import { LabelChips } from "./labels.tsx";

export type CardProps = {
  project: Project;
  owner?: Person | undefined;
  /** Who does the next step, if someone does. */
  doer?: Person | undefined;
  today: string;
  editable: boolean;
  showStage?: boolean;
  /** The drag handle, on the board only. */
  handle?: ReactNode;
  onOpen: () => void;
  onAsk: (stage: ProjectStage, position?: number) => void;
};

/** One project: title, next step or who it waits on, owner, due date, labels, and a move menu. */
export function ProjectCard({
  project: p,
  owner,
  doer,
  today,
  editable,
  showStage,
  handle,
  onOpen,
  onAsk,
}: CardProps) {
  const { t, i18n } = useTranslation();
  const move = useMoveProject();
  const moveTo = (to: ProjectStage) =>
    needsDetail(p, to) ? onAsk(to) : move.mutate({ id: p.id, stage: to });
  const next = nextStepOf(p);
  const overdue = p.stage !== "done" && !!p.dueOn && p.dueOn < today;

  return (
    <article className="flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-3 text-card-foreground shadow-xs">
      <div className="flex items-start gap-1">
        {handle}
        <button
          type="button"
          onClick={onOpen}
          dir="auto"
          className="min-w-0 flex-1 py-0.5 text-start font-medium wrap-break-word hover:underline focus-visible:underline"
        >
          {p.title}
        </button>
        {editable && (
          <DropdownMenu>
            <DropdownMenuTrigger
              className={buttonVariants({
                variant: "ghost",
                size: "icon-sm",
                className: "-me-1 text-muted-foreground",
              })}
              aria-label={t("projects.moveLabel", { title: p.title })}
            >
              <EllipsisIcon aria-hidden="true" />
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
      {/* Both languages end these lines with the person's words, so they go after the text in a <bdi>. */}
      {p.stage === "waiting" && p.waitingOn ? (
        <p className="text-sm wrap-break-word">
          {t("projects.waitingOn", { who: "" })}
          <bdi>{p.waitingOn}</bdi>
        </p>
      ) : (
        p.stage === "doing" && (
          <p className="text-sm wrap-break-word">
            {next ? (
              <>
                {t("projects.next", { step: "" })}
                <bdi>{next.title}</bdi>
                {doer && (
                  <>
                    {" · "}
                    <bdi>{personName(doer, i18n.language)}</bdi>
                  </>
                )}
              </>
            ) : (
              t(p.steps.length ? "projects.steps.allDone" : "projects.steps.none")
            )}
          </p>
        )
      )}
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        {owner && (
          <span className="flex items-center" title={personName(owner, i18n.language)}>
            <Avatar className="size-6" aria-hidden="true">
              <AvatarFallback className="text-[0.625rem]">
                {owner.givenName[0]}
                {owner.familyName[0]}
              </AvatarFallback>
            </Avatar>
            <span className="sr-only">{personName(owner, i18n.language)}</span>
          </span>
        )}
        {p.dueOn &&
          // Only overdue is loud; an ordinary due date is quiet text.
          (overdue ? (
            <Badge
              variant="destructive"
              className="h-auto max-w-full whitespace-normal"
              title={shortDate(p.dueOn, i18n.language)}
            >
              {t("projects.overdue", { date: shortDate(p.dueOn, i18n.language) })}
            </Badge>
          ) : (
            <span className="flex items-center gap-1" title={shortDate(p.dueOn, i18n.language)}>
              <eventKindIcon.due aria-hidden="true" className="size-3.5" />
              {t("projects.dueOn", { date: relativeDay(p.dueOn, today, i18n.language) })}
            </span>
          ))}
        {isStale(p, today) && (
          <Badge variant="warning" className="h-auto max-w-full whitespace-normal">
            {t("projects.stale")}
          </Badge>
        )}
        {showStage && <Badge variant="outline">{t(`projects.stage.${p.stage}`)}</Badge>}
        <LabelChips labels={p.labels} />
      </div>
      {move.isError && <ErrorText>{t("projects.notSaved")}</ErrorText>}
    </article>
  );
}
