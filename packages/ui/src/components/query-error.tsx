import type { ParseKeys } from "i18next";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import { ErrorText } from "@school-os/ui/components/error-text";
import { cn } from "@school-os/ui/lib/utils";

/** The kinds with a message: "network" for the key "errors.network". */
type KindOf<Key> = Key extends `errors.${infer Kind}` ? Kind : never;

/**
 * Data that didn't load: the reason in the reader's language and a way to try again, in place of the
 * list or the skeleton. `kind` is `errorKind(query.error)` from the contract.
 */
export function QueryError({
  kind,
  onRetry,
  className,
}: {
  kind: KindOf<ParseKeys>;
  onRetry: () => unknown;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <div className={cn("flex flex-wrap items-center gap-3", className)}>
      <ErrorText>{t(`errors.${kind}`)}</ErrorText>
      <Button variant="outline" size="sm" onClick={() => void onRetry()}>
        {t("queryError.retry")}
      </Button>
    </div>
  );
}
