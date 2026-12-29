import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@school-os/ui/components/dialog";
import { ErrorText } from "@school-os/ui/components/error-text";
import { ToggleGroup, ToggleGroupItem } from "@school-os/ui/components/toggle-group";

import { useSetPosted } from "../hooks.ts";

/**
 * When students and parents see this work's scores. Showing them always asks first and says how many
 * show, so no score reaches a family by surprise.
 */
export function PostScores({
  assignmentId,
  posted,
  marked,
  onAsk,
}: {
  assignmentId: string;
  posted: boolean;
  /** Students with a score or comment that posting shows. */
  marked: number;
  /** The question is open: time to read how many there are now. */
  onAsk: () => void;
}) {
  const { t } = useTranslation();
  const setPosted = useSetPosted();
  const [asking, setAsking] = useState(false);
  const id = useId();
  const now = useRef<HTMLButtonElement>(null);
  const ask = () => {
    setPosted.reset();
    setAsking(true);
    onAsk();
  };
  const failed = setPosted.isError && <ErrorText>{t("work.postFailed")}</ErrorText>;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <span id={id} className="text-sm font-medium">
          {t("work.whoSees")}
        </span>
        <ToggleGroup
          aria-labelledby={id}
          variant="outline"
          className="flex-wrap"
          value={[posted ? "now" : "later"]}
          onValueChange={(v: unknown[]) => {
            if (setPosted.isPending) return;
            if (v[0] === "now" && !posted) ask();
            if (v[0] === "later" && posted) setPosted.mutate({ assignmentId, posted: false });
          }}
        >
          <ToggleGroupItem ref={now} value="now">
            {t("work.seeNow")}
          </ToggleGroupItem>
          <ToggleGroupItem value="later">{t("work.seeWhenPosted")}</ToggleGroupItem>
        </ToggleGroup>
        {!posted && (
          <Button disabled={setPosted.isPending} onClick={ask}>
            {t("work.post")}
          </Button>
        )}
      </div>
      {!asking && failed}
      <Dialog open={asking} onOpenChange={setAsking}>
        {/* "Post scores" is gone once they are posted. */}
        <DialogContent finalFocus={() => now.current}>
          <DialogHeader>
            <DialogTitle className="pe-8 leading-snug">{t("work.postTitle")}</DialogTitle>
            <DialogDescription>{t("work.postNow", { count: marked })}</DialogDescription>
          </DialogHeader>
          {failed}
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>{t("work.cancel")}</DialogClose>
            <Button
              disabled={setPosted.isPending}
              onClick={() =>
                setPosted.mutate(
                  { assignmentId, posted: true },
                  { onSuccess: () => setAsking(false) },
                )
              }
            >
              {t("work.post")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
