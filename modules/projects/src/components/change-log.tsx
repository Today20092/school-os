import { useTranslation } from "react-i18next";
import type { AuditEntry, Person } from "@school-os/contract";
import { nameOf } from "../labels.ts";

/** Who changed a step, moved or deleted which project, or changed who can see it, and when. */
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
                : e.action === "project.visibility"
                  ? t(e.to === "staff" ? "projects.logOpened" : "projects.logClosed", {
                      who: name(e.actorId),
                      title: e.title,
                    })
                  : e.action === "project.step"
                    ? t(`projects.logStep.${e.change}`, {
                        who: name(e.actorId),
                        title: e.title,
                        step: (e.after ?? e.before)?.title,
                      })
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
