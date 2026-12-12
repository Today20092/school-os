// Turns an unexpected error into something a person can report in one tap: the code the server or
// this file gave it (issue 377), the feedback sheet opened with that code, and the text to copy
// when the server can't be reached. Never an error message or a query string: both can hold names.
import { errorKind, errorRefOf, newErrorRef, type ApiClient } from "@school-os/contract";
import type { FeedbackCategory } from "@school-os/contract";
import { toast } from "@school-os/ui/components/toast";
import type { MutationMeta } from "@tanstack/react-query";
import i18n from "./i18n.ts";

export const APP_VERSION = import.meta.env.VITE_APP_VERSION ?? "dev";

/** A fault, not an answer such as "forbidden" or "not found". A crash in a screen is often a TypeError, which errorKind reads as "network". */
const isFault = (error: unknown) => ["server", "network", "unknown"].includes(errorKind(error));

// The same error is asked about by the report and by the screen that shows it.
const refs = new Map<unknown, string>();

/** The error's code: the server's when it sent one, else one made here. Undefined for an expected refusal. */
export function crashRef(error: unknown): string | undefined {
  if (!isFault(error)) return undefined;
  const known = errorRefOf(error) ?? refs.get(error);
  if (known) return known;
  const ref = newErrorRef();
  refs.set(error, ref);
  return ref;
}

/** Records that a screen crashed. Best effort: without a connection or a session it is dropped. */
export function reportCrash(client: ApiClient, error: unknown) {
  const ref = crashRef(error);
  if (!ref) return;
  client.incidents
    .reportClient({
      ref,
      route: location.pathname,
      errorName: error instanceof Error ? error.name : typeof error,
      appVersion: APP_VERSION,
    })
    .catch(() => {});
}

export type FeedbackPrefill = { category: FeedbackCategory; errorRef?: string | undefined };
let openSheet: ((prefill: FeedbackPrefill) => void) | undefined;

/** The feedback button registers here, so an error screen or a toast can open its sheet. */
export function onOpenFeedback(open: (prefill: FeedbackPrefill) => void) {
  openSheet = open;
  return () => {
    if (openSheet === open) openSheet = undefined;
  };
}
export const openFeedback = (prefill: FeedbackPrefill) => openSheet?.(prefill);

/** After a change fails on the server's side: offers to report it, beside the screen's own message. */
export function offerReport(error: unknown, meta: MutationMeta | undefined) {
  if (errorKind(error) !== "server" || meta?.["reportsItself"]) return;
  const errorRef = errorRefOf(error);
  toast.add({
    title: i18n.t("feedback.error.title"),
    description: errorRef,
    type: "error",
    action: {
      label: i18n.t("feedback.error.report"),
      onAction: () => openFeedback({ category: "broken", errorRef }),
    },
  });
}

/** What to send by hand when the server can't take a report. */
export const errorDetails = (errorRef: string | undefined) =>
  [errorRef, location.pathname, `school-os ${APP_VERSION}`].filter(Boolean).join(" · ");
