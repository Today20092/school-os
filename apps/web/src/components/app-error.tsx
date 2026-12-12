import { Component, type ReactNode } from "react";
import { useQueryErrorResetBoundary } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { errorKind } from "@school-os/contract";
import { Alert, AlertDescription, AlertTitle } from "@school-os/ui/components/alert";
import { Button, buttonVariants } from "@school-os/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@school-os/ui/components/empty";
import { isSignedOut } from "../lib/api-client.ts";
import { crashRef, openFeedback } from "../lib/error-report.ts";
import { CopyErrorDetails } from "./copy-error-details.tsx";

/**
 * A code file that didn't load: a deploy replaced the files this tab was built against, or the
 * device is offline. Messages from Chrome, Firefox, Safari and Vite's preload helper.
 */
export function isChunkLoadError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /dynamically imported module|importing a module script failed|unable to preload css/i.test(
      error.message,
    )
  );
}

const reload = () => location.reload();

/** The whole app failed to load (server down, or a bug): say so and offer a retry. */
export function AppError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t, i18n } = useTranslation();
  const chunk = isChunkLoadError(error);
  return (
    <main dir={i18n.dir()} className="flex min-h-svh items-center justify-center bg-muted p-4">
      <Alert variant="destructive" role="alert" className="max-w-md">
        <AlertTitle>
          <h1>{t(chunk ? "newVersion.title" : "appError.title")}</h1>
        </AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-3">
          <p>{t(chunk ? "newVersion.description" : "appError.description")}</p>
          {!chunk && <p className="text-xs">{t(`errors.${errorKind(error)}`)}</p>}
          <Button variant="outline" onClick={chunk ? reload : onRetry}>
            {t(chunk ? "newVersion.reload" : "appError.retry")}
          </Button>
          {!chunk && <CopyErrorDetails errorRef={crashRef(error)} />}
        </AlertDescription>
      </Alert>
    </main>
  );
}

/** Catches what the router can't: a provider or boot error above it. Retrying reloads the page. */
export class RootErrorBoundary extends Component<{ children: ReactNode }, { error?: [unknown] }> {
  override state: { error?: [unknown] } = {};

  static getDerivedStateFromError(error: unknown) {
    return { error: [error] };
  }

  override render() {
    const { error } = this.state;
    return error ? <AppError error={error[0]} onRetry={reload} /> : this.props.children;
  }
}

/** One screen failed inside the shell: the sidebar and the other screens keep working. */
export function ScreenError({ error, reset }: { error: unknown; reset: () => void }) {
  const { t } = useTranslation();
  const queries = useQueryErrorResetBoundary();
  // Signed out: the root route shows the sign-in screen instead.
  if (isSignedOut(error)) throw error;
  const chunk = isChunkLoadError(error);
  return (
    <Empty role="alert">
      <EmptyHeader>
        <EmptyTitle>
          <h1>{t(chunk ? "newVersion.title" : "screenError.title")}</h1>
        </EmptyTitle>
        <EmptyDescription>
          {t(chunk ? "newVersion.description" : "screenError.description")}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="flex-row flex-wrap justify-center">
        {chunk ? (
          <Button onClick={reload}>{t("newVersion.reload")}</Button>
        ) : (
          <>
            <Button
              onClick={() => {
                // A failed query would throw its cached error again without this.
                queries.reset();
                reset();
              }}
            >
              {t("screenError.retry")}
            </Button>
            <ReportButton errorRef={crashRef(error)} />
            <Link to="/" className={buttonVariants({ variant: "outline" })}>
              {t("screenError.home")}
            </Link>
          </>
        )}
      </EmptyContent>
    </Empty>
  );
}

/** Opens the feedback sheet on "Something broke", with the error's code when there is one. */
function ReportButton({ errorRef }: { errorRef?: string | undefined }) {
  const { t } = useTranslation();
  return (
    <Button variant="outline" onClick={() => openFeedback({ category: "broken", errorRef })}>
      {t("feedback.error.report")}
    </Button>
  );
}

/** An unknown or stale address, shown inside the shell. */
export function NotFound() {
  const { t } = useTranslation();
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <h1>{t("notFound.title")}</h1>
        </EmptyTitle>
        <EmptyDescription>{t("notFound.description")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Link to="/">{t("notFound.home")}</Link>
        <ReportButton />
      </EmptyContent>
    </Empty>
  );
}
