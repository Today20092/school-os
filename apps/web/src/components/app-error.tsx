import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@school-os/ui/components/alert";
import { Button } from "@school-os/ui/components/button";

/** The whole app failed to load (server down, or a bug): say so and offer a retry. */
export function AppError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t, i18n } = useTranslation();
  return (
    <main dir={i18n.dir()} className="flex min-h-svh items-center justify-center bg-muted p-4">
      <Alert variant="destructive" role="alert" className="max-w-md">
        <AlertTitle>
          <h1>{t("appError.title")}</h1>
        </AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-3">
          <p>{t("appError.description")}</p>
          <p className="text-xs">{error instanceof Error ? error.message : String(error)}</p>
          <Button variant="outline" onClick={onRetry}>
            {t("appError.retry")}
          </Button>
        </AlertDescription>
      </Alert>
    </main>
  );
}
