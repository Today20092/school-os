import "@school-os/ui/globals.css";
import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { ApiProvider, FRESH_FOR, refresh, setFreshness } from "@school-os/contract/react";
import { Toaster, toast } from "@school-os/ui/components/toast";
import { isChunkLoadError, RootErrorBoundary } from "./components/app-error.tsx";
import { forgetViewerId, storedViewerId, storeViewerId, viewerFromUrl } from "./core/hooks.ts";
import { offerReport, reportCrash } from "./lib/error-report.ts";
import { retryQuery } from "@school-os/contract";
import { changedBy, createServerClient, isSignedOut } from "./lib/api-client.ts";
import { pendingChanges, sessionEnded, startOfflineQueue } from "./lib/device.ts";
import { browserStorage } from "./lib/offline-queue.ts";
import i18n from "./lib/i18n.ts";
import { router } from "./router.tsx";

// Every call goes to the school-os server on this origin (issue 305). A development server (pnpm dev,
// the browser checks) also offers View as: ?as=<personId> or the account menu picks the person, and
// the client signs in as them with the server's development picker. A real school has no picker, so
// it refuses them and the app goes on as the signed-in person.
const viewAs = viewerFromUrl(location.search);
if (viewAs) storeViewerId(viewAs);
// The Vite dev server opens as the fake school's demo teacher (DEMO.teacher) until View as picks another.
const viewer = () => storedViewerId() ?? (import.meta.env.DEV ? "staff-math" : undefined);
const queryClient = new QueryClient({
  mutationCache: new MutationCache({
    onError: (error, _input, _context, mutation) => offerReport(error, mutation.meta),
  }),
  defaultOptions: {
    // Only a network or server failure is worth retrying; signed out, forbidden or not found is final.
    queries: { staleTime: FRESH_FOR.changing, retry: retryQuery },
    // Run changes even when the browser says it is offline: a queueable change then waits in the
    // offline queue and the screen says so, and any other change fails with a message. By default
    // TanStack Query pauses them, leaving the button busy and the change only in memory.
    mutations: { networkMode: "always" },
  },
});
setFreshness(queryClient);
const { client, queue } = createServerClient({
  url: `${location.origin}/rpc`,
  getViewerId: viewer,
  onViewerRefused: forgetViewerId,
  storage: browserStorage,
  onSignedOut: () => sessionEnded(queryClient),
  // Screens then show what the server saved before the change leaves the queue.
  onSent: (changes) =>
    refresh(queryClient, [...new Set(changes.flatMap((c) => changedBy(c.path)))]),
});
startOfflineQueue(queue);
// The server's file storage.
const files = {
  upload: async (file: File) => {
    // The body is the file itself, so the server can stream it instead of parsing a form.
    const res = await fetch("/files", {
      method: "POST",
      body: file,
      headers: { "content-type": file.type || "application/octet-stream" },
      credentials: "include",
    });
    const json: unknown = await res.json();
    const key = json && typeof json === "object" ? Reflect.get(json, "key") : undefined;
    if (!res.ok || typeof key !== "string") throw new Error(`Upload failed (${res.status})`);
    return { key };
  },
  url: (key: string) => `/files/${encodeURIComponent(key)}`,
};

// A deploy replaced the files this tab was built against: offer a reload, once.
let reloadOffered = false;
window.addEventListener("vite:preloadError", () => {
  if (reloadOffered) return;
  reloadOffered = true;
  toast.add({
    title: i18n.t("newVersion.title"),
    description: i18n.t("newVersion.description"),
    duration: Infinity,
    action: { label: i18n.t("newVersion.reload"), onAction: () => location.reload() },
  });
});

const root = document.getElementById("root");
if (!root) throw new Error("index.html is missing #root");

createRoot(root, {
  // React logs every error a boundary catches. Signed out is how the sign-in screen opens, not a fault.
  onCaughtError: (error) => {
    if (isSignedOut(error)) return;
    reportError(error);
    // A deploy replaced this tab's files; a reload fixes it, so it isn't a fault to look into.
    if (!isChunkLoadError(error)) reportCrash(client, error);
  },
}).render(
  <StrictMode>
    <I18nextProvider i18n={i18n}>
      <RootErrorBoundary>
        <ApiProvider client={client} files={files} pending={pendingChanges}>
          <QueryClientProvider client={queryClient}>
            <Toaster>
              <RouterProvider router={router} />
            </Toaster>
          </QueryClientProvider>
        </ApiProvider>
      </RootErrorBoundary>
    </I18nextProvider>
  </StrictMode>,
);
