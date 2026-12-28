import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { AuditEntry, Person, PersonId, Project } from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import { Dialog, DialogContent, DialogFooter } from "@school-os/ui/components/dialog";
import type { PendingMove } from "../board.ts";
import { Details } from "../components/project-details.tsx";
import { EditForm } from "../components/project-forms.tsx";

/** One project in a dialog: its details, or the edit form. */
export function ProjectSheet({
  project: p,
  staff,
  left,
  log,
  meId,
  today,
  editable,
  deletable,
  pending,
  onAsk,
  onClose,
}: {
  project?: Project | undefined;
  staff: Person[];
  /** Those of `staff` who left the school; known once the project is. */
  left: readonly string[] | undefined;
  log: AuditEntry[];
  meId: PersonId;
  today: string;
  editable: boolean;
  deletable: boolean;
  pending?: PendingMove | undefined;
  onAsk: (move: PendingMove | undefined) => void;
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
            <EditForm
              key={p.id}
              project={p}
              staff={staff.filter((s) => !left?.includes(s.id) || s.id === p.ownerId)}
              onDone={() => setEditing(false)}
            />
          ) : (
            <Details
              // A fresh view per project, so a half-typed comment never moves to another one.
              key={p.id}
              project={p}
              staff={staff}
              left={left}
              log={log}
              meId={meId}
              today={today}
              editable={editable}
              deletable={deletable}
              asking={editable && pending && pending.stage !== p.stage ? pending : undefined}
              onAsk={onAsk}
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
