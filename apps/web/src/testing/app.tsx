// Renders the whole app at a path, as one fake person, wired the way main.tsx wires it, so a test
// drives the screens as a user would: real routes, shell, English text, and the school-os server
// on PostgreSQL seeded with the fake school, one school per test file (issue 305). Like the server's
// suites, these need PostgreSQL: wrap a file's tests in `describeServer`, which skips with SKIP_DB_TESTS=1.
// The helpers below find things by what a person sees (text, labels, button names), not by markup.
import { type ApiClient, type SectionId } from "@school-os/contract";
import { ApiProvider, createApiUtils } from "@school-os/contract/react";
import { toast, Toaster } from "@school-os/ui/components/toast";
import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterAll, afterEach, beforeAll, vi } from "vitest";
import { cookieOf, FAKE_SCHOOL_NOW, suiteDatabases } from "../../../server/src/test-databases.ts";
import { describePostgres } from "../../../server/src/testing.ts";
import { createServerClient } from "../lib/api-client.ts";
import { shownOnScreens } from "../lib/device.ts";
import { offerReport } from "../lib/error-report.ts";
import type { OfflineQueue } from "../lib/offline-queue.ts";
import { queryCache } from "../lib/query-cache.ts";
import i18n from "../lib/i18n.ts";
import { createAppRouter } from "../router.tsx";

/** The fake school's people these tests view as (DEMO in packages/fake-data, which the app never imports). */
export const DEMO = {
  teacher: "staff-math",
  principal: "staff-principal",
  office: "staff-office",
  parent: "guardian-demo-1",
  studentHigh: "student-demo-10",
};

/** `describe` for screen tests: they need the server's PostgreSQL, and skip without it. */
export const describeServer = describePostgres;

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

type Server = { fetch: (request: Request) => Response | Promise<Response> };
let server: Server | undefined;
const inFlight = new Set<Promise<Response>>();
if (process.env["CONTROL_DATABASE_URL"]) {
  const dbs = suiteDatabases("web");
  let closeAll = async () => {};
  beforeAll(async () => {
    process.env["CONTROL_DATABASE_URL"] = dbs.url("control");
    // The fake school's fixed day, so "today" matches its seeded records.
    (await import("../../../server/src/clock.ts")).setNow(FAKE_SCHOOL_NOW);
    // A file's tests are a few people making hundreds of calls a minute. security.test.ts checks the limits.
    vi.doMock(import("../../../server/src/request-guards.ts"), async (original) => ({
      ...(await original()),
      rateLimit: () => () => true,
    }));
    ({ app: server } = await import("../../../server/src/app.ts"));
    const index = await import("../../../server/src/db/index.ts");
    // A test file that imports the server at its top loads it with the shared control database.
    if (index.CONTROL_DATABASE_URL !== dbs.url("control"))
      throw new Error("Import the server's modules in beforeAll.");
    ({ closeAll } = index);
    const { seed } = await import("../../../server/src/db/seed.ts");
    await seed({ hostname: "localhost", databaseUrl: dbs.url("school") });
  }, 120_000);
  afterAll(async () => {
    // Unmount cancels the browser request, but the in-process handler may still be
    // finishing its SQL. In particular, live Staff Hub reads overlap navigation.
    await Promise.allSettled(inFlight);
    await closeAll();
    await dbs.drop();
  }, 60_000);
}

type SentRefresh = { refresh: () => Promise<unknown> };

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  // Toasts outlive the page that showed them.
  toast.dismiss();
  document.body.replaceChildren();
  localStorage.clear();
  await i18n.changeLanguage("en");
});

/**
 * The seeded school as `viewerId`, through the app's own client, so View as signs in with the
 * server's development picker as it does in the browser. `viewAs` switches the person, so a test
 * can set things up as one person and look as another.
 *
 * `network` is the connection, for tests of what a screen shows before and after the server
 * answers: `held` delays every answer until it settles or the app stops waiting,
 * `offline` fails calls as a dropped connection does, and `refuse` names one procedure (such as "attendance/take") the server turns
 * away with a 403, and `broken` one that fails with a 500. `calls` lists what was asked. `lost` names one the server does, but whose answer never arrives. `queue` is the offline queue; `queue.setOwner(id)` turns it on as the shell does.
 */
export function fakeSchool(viewerId: string = DEMO.teacher) {
  let viewer = viewerId;
  let cookie = "";
  const network: {
    held?: Promise<void> | undefined;
    /** Holds only this procedure. */
    heldOnly?: string | undefined;
    offline?: boolean | undefined;
    refuse?: string | undefined;
    broken?: string | undefined;
    calls: string[];
    lost?: string | undefined;
  } = { calls: [] };
  // The browser's cookie jar, in front of the server in this process.
  const send = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!server) throw new Error("No server: screen tests need PostgreSQL (describeServer).");
    const request = new Request(input, init);
    network.calls.push(new URL(request.url).pathname.replace("/rpc/", ""));
    if (
      network.held &&
      (!network.heldOnly || new URL(request.url).pathname === `/rpc/${network.heldOnly}`)
    )
      await Promise.race([
        network.held,
        new Promise((_, reject) => {
          const { signal } = request;
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
      ]);
    if (network.offline) throw new TypeError("Failed to fetch");
    if (network.refuse && new URL(request.url).pathname === `/rpc/${network.refuse}`)
      return Response.json(
        { json: { defined: false, code: "FORBIDDEN", status: 403, message: "Refused." } },
        { status: 403 },
      );
    if (network.broken && new URL(request.url).pathname === `/rpc/${network.broken}`)
      return Response.json(
        { json: { defined: false, code: "INTERNAL_SERVER_ERROR", status: 500, message: "Broke." } },
        { status: 500 },
      );
    if (cookie) request.headers.set("cookie", cookie);
    const response = Promise.resolve(server.fetch(request));
    inFlight.add(response);
    try {
      const received = await response;
      cookie = cookieOf(received) || cookie;
      if (network.lost && new URL(request.url).pathname === `/rpc/${network.lost}`)
        throw new TypeError("Failed to fetch");
      return received;
    } finally {
      inFlight.delete(response);
    }
  };
  // A queued change was saved: renderApp refreshes the screens, as main.tsx does.
  const sent = { refresh: async (): Promise<unknown> => undefined };
  const { client, queue } = createServerClient({
    url: "http://localhost/rpc",
    getViewerId: () => viewer,
    storage: localStorage,
    fetch: send,
    onSent: () => sent.refresh(),
  });
  return { client, queue, network, sent, viewAs: (id: string) => (viewer = id) };
}

/** New homework on paper in a class, which nobody can turn in online: every student is there to grade. */
export async function paperWork({ client }: { client: ApiClient }, sectionId: SectionId) {
  const { assignments } = client;
  const { categories } = await assignments.list({ sectionId });
  const { lineItem } = await assignments.save({
    sectionId,
    categoryId: categories[0]?.id ?? "",
    title: "On paper",
    kind: "homework",
    description: "",
    dueAt: "2026-12-14T15:00:00",
    pointsPossible: 10,
    submission: "paper",
    attachments: [],
  });
  return lineItem.id;
}

export async function renderApp(
  path: string,
  school: { client: ApiClient; queue?: OfflineQueue; sent?: SentRefresh } | string = DEMO.teacher,
) {
  const { client, queue, sent } = typeof school === "string" ? fakeSchool(school) : school;
  // No retries: a refused call shows its error at once instead of waiting out the backoff.
  const queryClient = new QueryClient({
    queryCache: queryCache(),
    mutationCache: new MutationCache({
      onError: (error, _input, _context, mutation) => offerReport(error, mutation.meta),
    }),
    defaultOptions: { queries: { retry: false } },
  });
  if (sent) sent.refresh = () => shownOnScreens(queryClient.invalidateQueries());
  const router = createAppRouter(
    { api: createApiUtils(client), queryClient },
    createMemoryHistory({ initialEntries: [path] }),
  );
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const r = root;
  await act(async () =>
    r.render(
      <I18nextProvider i18n={i18n}>
        <ApiProvider
          client={client}
          pending={
            queue && {
              subscribe: (l) => queue.subscribe(l),
              get: () => queue.pending(),
              kept: () => queue.kept(),
            }
          }
        >
          <QueryClientProvider client={queryClient}>
            <Toaster>
              <RouterProvider router={router} />
            </Toaster>
          </QueryClientProvider>
        </ApiProvider>
      </I18nextProvider>,
    ),
  );
  return { router, client, queryClient };
}

/** Retries `find` while the screen loads and settles, until it returns something. */
export async function waitFor<T extends (object & { then?: never }) | string | number | boolean>(
  // Never a promise: it isn't awaited, so it would pass at once.
  find: () => T | null | undefined | false,
  what: string,
  ms = 4000,
) {
  const until = Date.now() + ms;
  for (;;) {
    const found = find();
    if (found) return found;
    if (Date.now() > until)
      throw new Error(`Timed out waiting for ${what}. Page: ${document.body.textContent}`);
    await act(() => new Promise((r) => setTimeout(r, 10)));
  }
}

const squash = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const accessibleName = (el: Element) =>
  squash(
    el.getAttribute("aria-label") ??
      el
        .getAttribute("aria-labelledby")
        ?.split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent)
        .join(" ") ??
      el.textContent,
  );
const matches = (text: string, want: string | RegExp) =>
  typeof want === "string" ? text === want : want.test(text);
const all = <E extends Element = HTMLElement>(selector: string, within: ParentNode = document) => [
  ...within.querySelectorAll<E>(selector),
];

/** Buttons, links and menu items with this name, in page order. */
export const buttons = (name: string | RegExp, within?: ParentNode) =>
  all("button, a, [role=menuitemradio], [role=menuitem], [role=option]", within).filter((el) =>
    matches(accessibleName(el), name),
  );

export const findButton = (name: string | RegExp, within?: ParentNode) =>
  waitFor(() => buttons(name, within)[0], `a button named ${name}`);

/** The innermost element whose text contains `text`. */
export const findText = (text: string | RegExp, within: ParentNode = document) =>
  waitFor(
    () =>
      all(within === document ? "body *" : "*", within)
        .filter((el) =>
          typeof text === "string"
            ? el.textContent?.includes(text)
            : text.test(el.textContent ?? ""),
        )
        .at(-1),
    `text ${text}`,
  );

export const queryText = (text: string) => document.body.textContent?.includes(text) ?? false;

/** The text field a label (or aria-label) names. */
export const findField = (label: string | RegExp) =>
  waitFor(() => {
    const control = labelled(label);
    if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement)
      return control;
    return all<HTMLInputElement | HTMLTextAreaElement>("input, textarea").find((el) =>
      matches(squash(el.getAttribute("aria-label")), label),
    );
  }, `a field labelled ${label}`);

const labelled = (label: string | RegExp) => {
  const byLabel = all<HTMLLabelElement>("label").find((l) => matches(squash(l.textContent), label));
  return byLabel ? document.getElementById(byLabel.htmlFor) : null;
};

/** Opens the drop-down a label names and picks the option with this name. */
export async function choose(label: string | RegExp, option: string) {
  const trigger = await waitFor(() => labelled(label), `a drop-down labelled ${label}`);
  await act(async () => {
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    trigger.click();
  });
  await click(
    await waitFor(
      () => all("[role=option]").find((o) => squash(o.textContent) === option),
      `option ${option}`,
    ),
  );
}

/** A group (toggle group, radio group, list) by its accessible name. */
export const findGroup = (name: string | RegExp) =>
  waitFor(
    () =>
      all("[role=group], [role=radiogroup], nav, form").find((el) =>
        matches(accessibleName(el), name),
      ),
    `a group named ${name}`,
  );

export const click = (el: HTMLElement) => act(async () => el.click());

/** Types a whole value the way React sees it: through the element's own value setter. */
export const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    Reflect.set(proto.prototype, "value", value, el);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

/** Chooses a file in a file input, as the file picker would. */
export const chooseFile = (input: HTMLInputElement, file: File) =>
  act(async () => {
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
