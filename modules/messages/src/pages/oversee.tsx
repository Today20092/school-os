import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Field, FieldLabel } from "@school-os/ui/components/field";
import { Textarea } from "@school-os/ui/components/textarea";
import { useOversee } from "../hooks.ts";
import { Conversation } from "./conversation.tsx";
import { BackLink } from "./parts.tsx";

/**
 * Principal and Office open a conversation they are not in, from a link someone shared. They give
 * a reason first, which the audit log keeps (docs/privacy.md); the thread then opens read only.
 */
export function Oversee({ threadId }: { threadId: string }) {
  const { t } = useTranslation();
  const oversee = useOversee();
  const id = useId();
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  if (oversee.data) return <Conversation thread={oversee.data} overseen />;
  const short = reason.trim().length < 3;

  return (
    <form
      noValidate
      className="flex flex-col gap-3 rounded-xl border bg-card p-4"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (!short) oversee.mutate({ threadId, reason: reason.trim() });
      }}
    >
      <BackLink />
      <h2 className="font-heading font-semibold">{t("messages.oversee.title")}</h2>
      <p className="text-sm text-muted-foreground">{t("messages.oversee.explain")}</p>
      <Field data-invalid={(tried && short) || undefined}>
        <FieldLabel htmlFor={id}>{t("messages.oversee.reason")}</FieldLabel>
        <Textarea
          id={id}
          dir="auto"
          rows={3}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          aria-invalid={(tried && short) || undefined}
        />
        {tried && short && <ErrorText>{t("messages.oversee.reasonNeeded")}</ErrorText>}
      </Field>
      {oversee.isError && <ErrorText>{t("messages.oversee.failed")}</ErrorText>}
      <Button type="submit" className="self-start" disabled={oversee.isPending}>
        {t("messages.oversee.open")}
      </Button>
    </form>
  );
}
