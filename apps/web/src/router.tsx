import { createRootRoute, createRoute, createRouter, Outlet } from "@tanstack/react-router";
import {
  CoverPage,
  EmergencyAlertsPage,
  ExportsPage,
  ImportPage,
  PermissionsPage,
  WebhooksPage,
} from "@school-os/module-admin";
import { CalendarPage } from "@school-os/module-calendar";
import { HomePage, WorkPage } from "@school-os/module-home";
import { AlertTemplate, SectionId } from "@school-os/contract";

import { InboxPage } from "@school-os/module-messages";
import { ProjectsPage } from "@school-os/module-projects";
import { DiscussionsPage } from "@school-os/module-discussions";
import { AttendancePage } from "@school-os/module-attendance";
import { GlancePage, GradebookPage, GradesPage } from "@school-os/module-gradebook";
import {
  AnnouncementsPage,
  AssignmentsPage,
  ClassesPage,
  ClassLayout,
  GradePage,
  RosterPage,
} from "@school-os/module-roster";
import type { ReactNode } from "react";
import { z } from "zod";
import { AppError } from "./components/app-error.tsx";
import { SignIn } from "./components/sign-in.tsx";
import { isSignedOut } from "./lib/api-client.ts";
import { Shell } from "./shell.tsx";

// A search param that is missing or not a string reads as undefined, never an error.
const id = z.string().optional().catch(undefined);

const rootRoute = createRootRoute({
  component: Shell,
  // Signed out (or the session ended): the sign-in screen instead of the app.
  errorComponent: ({ error, reset }) =>
    isSignedOut(error) ? <SignIn /> : <AppError error={error} onRetry={reset} />,
});

const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  // ?student= is the child a parent picked, so Back and shared links keep it.
  validateSearch: z.object({ student: id }),
  component: function Home() {
    const { student } = homeRoute.useSearch();
    return <HomePage studentId={student} />;
  },
});

// One assignment for a student, or read-only for a parent (?student= is the child).
const workRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/work/$assignmentId",
  validateSearch: (search: Record<string, unknown>): { student?: string | undefined } => ({
    student: typeof search["student"] === "string" ? search["student"] : undefined,
  }),
  component: function Work() {
    const { assignmentId } = workRoute.useParams();
    return <WorkPage assignmentId={assignmentId} studentId={workRoute.useSearch().student} />;
  },
});

const classesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/classes",
  component: ClassesPage,
});

const gradesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/grades",
  // ?student= picks a parent's child, ?class= the class shown, so links and Back work.
  validateSearch: z.object({ student: id, class: id }),
  component: function Grades() {
    const search = gradesRoute.useSearch();
    return <GradesPage studentId={search.student} classId={search.class} />;
  },
});

const calendarRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/calendar",
  // ?event= opens one event and ?date= shows its day, so other screens can link to it.
  validateSearch: z.object({ event: id, date: z.iso.date().optional().catch(undefined) }),
  component: function Calendar() {
    const { event, date } = calendarRoute.useSearch();
    return <CalendarPage eventId={event} date={date} />;
  },
});

const inboxRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/inbox",
  // ?c= is the open conversation, ?compose a new message, so phone Back and links work.
  validateSearch: z.object({ c: id, compose: z.literal(true).optional().catch(undefined) }),
  component: function Inbox() {
    const { c, compose } = inboxRoute.useSearch();
    return <InboxPage threadId={c} compose={compose} />;
  },
});

const projectsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects",
  component: ProjectsPage,
});

const importRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/import",
  component: ImportPage,
});

const exportsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/exports",
  component: ExportsPage,
});

const permissionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/permissions",
  component: PermissionsPage,
});

const coverRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/cover",
  component: CoverPage,
});

const webhooksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/webhooks",
  component: WebhooksPage,
});

const alertsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/alerts",
  // ?template= opens the alert on that template, for example "All clear" from Home.
  validateSearch: z.object({ template: AlertTemplate.optional().catch(undefined) }),
  component: function Alerts() {
    return <EmergencyAlertsPage template={alertsRoute.useSearch().template} />;
  },
});

// Every page inside a class shares the breadcrumb, heading and tabs. Each tab comes from its module.
const classRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/classes/$sectionId",
  params: {
    parse: (raw) => ({ sectionId: SectionId.parse(raw["sectionId"]) }),
    stringify: ({ sectionId }) => ({ sectionId }),
  },
  component: function Class() {
    const { sectionId } = classRoute.useParams();
    return (
      <ClassLayout sectionId={sectionId}>
        <Outlet />
      </ClassLayout>
    );
  },
});

/** A tab inside a class: its module page, given the class. */
function classTab<const P extends string>(
  path: P,
  Page: (props: { sectionId: SectionId }) => ReactNode,
) {
  return createRoute({
    getParentRoute: () => classRoute,
    path,
    component: function ClassTab() {
      const { sectionId } = classRoute.useParams();
      return <Page sectionId={sectionId} />;
    },
  });
}

const gradeRoute = createRoute({
  getParentRoute: () => classRoute,
  path: "/assignments/$assignmentId",
  component: function Grade() {
    const { sectionId, assignmentId } = gradeRoute.useParams();
    return <GradePage sectionId={sectionId} assignmentId={assignmentId} />;
  },
});

// ?open= shows one discussion, so a link can point straight at it.
const discussionsRoute = createRoute({
  getParentRoute: () => classRoute,
  path: "/discussions",
  validateSearch: z.object({ open: id }),
  component: function Discussions() {
    const { sectionId } = classRoute.useParams();
    return <DiscussionsPage sectionId={sectionId} open={discussionsRoute.useSearch().open} />;
  },
});

export const router = createRouter({
  routeTree: rootRoute.addChildren([
    homeRoute,
    workRoute,
    classesRoute,
    calendarRoute,
    inboxRoute,
    projectsRoute,
    gradesRoute,
    importRoute,
    exportsRoute,
    permissionsRoute,
    coverRoute,
    webhooksRoute,
    alertsRoute,
    classRoute.addChildren([
      classTab("/", GlancePage),
      classTab("/announcements", AnnouncementsPage),
      classTab("/assignments", AssignmentsPage),
      gradeRoute,
      discussionsRoute,
      classTab("/grades", GradebookPage),
      classTab("/attendance", AttendancePage),
      classTab("/people", RosterPage),
    ]),
  ]),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
