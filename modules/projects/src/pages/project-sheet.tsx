import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { AuditEntry, Person, Project } from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import { Dialog, DialogContent, DialogFooter } from "@school-os/ui/components/dialog";
import type { PendingMove } from "../board.ts";
import { Details } from "../components/project-details.tsx";
import { EditForm } from "../components/project-forms.tsx";

/** One project in a dialog: its details, or the edit form. */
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
      <DialogContent className="flex flex-col gap-0 p-0 sm:max-w-xl">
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
