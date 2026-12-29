import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent as lazy,
  Navigate,
  Outlet,
  type RouterHistory,
} from "@tanstack/react-router";
import { AlertTemplate, hasRole, PersonId, SectionId } from "@school-os/contract";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import type { ApiCache } from "@school-os/contract/react";
import { preloadAttendance } from "@school-os/module-attendance";
import { preloadGradebook } from "@school-os/module-gradebook";
import { preloadAssignments, preloadClass } from "@school-os/module-roster";
import type { ReactNode } from "react";
import { z } from "zod";
import { AppError, NotFound, ScreenError } from "./components/app-error.tsx";
import { SignIn } from "./components/sign-in.tsx";
import { useMe } from "./core/hooks.ts";
import { isSignedOut } from "./lib/api-client.ts";
import { manifests } from "./menu.ts";
import { Shell } from "./shell.tsx";

// Every page is its own download, fetched when its route opens or a link to it is hovered, focused
// or touched (issue 444), so the first load carries the shell and not every module. Import pages
// only this way: a static import here puts the page back in the first download.
const ProjectsPage = lazy(
  () => import("@school-os/module-projects/pages/projects.tsx"),
  "ProjectsPage",
);
const NewsPage = lazy(() => import("@school-os/module-home/pages/news.tsx"), "NewsPage");
const MemoPage = lazy(() => import("@school-os/module-home/pages/memo.tsx"), "MemoPage");
const HomePage = lazy(() => import("@school-os/module-home/pages/home.tsx"), "HomePage");
const WorkPage = lazy(() => import("@school-os/module-home/pages/work.tsx"), "WorkPage");
const FamilyClassPage = lazy(
  () => import("@school-os/module-gradebook/pages/family-class.tsx"),
  "FamilyClassPage",
);
const GradeWorkingsPage = lazy(
  () => import("@school-os/module-gradebook/pages/grade-workings.tsx"),
  "GradeWorkingsPage",
);
const FamilyClassesPage = lazy(
  () => import("@school-os/module-gradebook/pages/family-classes.tsx"),
  "FamilyClassesPage",
);
const ClassesPage = lazy(() => import("@school-os/module-roster/pages/classes.tsx"), "ClassesPage");
const FamilyUnitsPage = lazy(
  () => import("@school-os/module-units/pages/family-units.tsx"),
  "FamilyUnitsPage",
);
const StudentDiscussionsPage = lazy(
  () => import("@school-os/module-discussions/pages/discussions.tsx"),
  "StudentDiscussionsPage",
);
const CalendarPage = lazy(
  () => import("@school-os/module-calendar/pages/calendar.tsx"),
  "CalendarPage",
);
const StudentsPage = lazy(
  () => import("@school-os/module-roster/pages/students.tsx"),
  "StudentsPage",
);
const StudentPage = lazy(() => import("@school-os/module-roster/pages/student.tsx"), "StudentPage");
const InboxPage = lazy(() => import("@school-os/module-messages/pages/inbox.tsx"), "InboxPage");
const StaffHubPage = lazy(
  () => import("@school-os/module-staff-hub/pages/staff-hub.tsx"),
  "StaffHubPage",
);
const ImportPage = lazy(() => import("@school-os/module-admin/pages/import.tsx"), "ImportPage");
const EmergencyAlertsPage = lazy(
  () => import("@school-os/module-admin/pages/alerts.tsx"),
  "EmergencyAlertsPage",
);
const ClassLayout = lazy(
  () => import("@school-os/module-roster/pages/class-layout.tsx"),
  "ClassLayout",
);
const GradePage = lazy(() => import("@school-os/module-roster/pages/grade.tsx"), "GradePage");
const QuizBuilderPage = lazy(
  () => import("@school-os/module-quizzes/pages/builder.tsx"),
  "QuizBuilderPage",
);
const RubricBuilderPage = lazy(
  () => import("@school-os/module-rubrics/pages/builder.tsx"),
  "RubricBuilderPage",
);
const GroupAttendancePage = lazy(
  () => import("@school-os/module-attendance/pages/attendance.tsx"),
  "GroupAttendancePage",
);
const DiscussionsPage = lazy(
  () => import("@school-os/module-discussions/pages/discussions.tsx"),
  "DiscussionsPage",
);

/** A route component that renders a lazy page: preloading the route fetches the page's code too. */
function showing<C extends () => ReactNode>(page: { preload?: () => unknown }, component: C) {
  return Object.assign(component, {
    preload: async () => {
      await page.preload?.();
    },
  });
}

// A search param that is missing or not a string reads as undefined, never an error.
const id = z.string().optional().catch(undefined);

const rootRoute = createRootRouteWithContext<ApiCache>()({
  component: Shell,
  // Signed out (or the session ended): the sign-in screen instead of the app.
  errorComponent: ({ error, reset }) =>
    isSignedOut(error) ? <SignIn /> : <AppError error={error} onRetry={reset} />,
});

const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  // ?student= is the child a parent picked, so Back and shared links keep it.
  validateSearch: z.object({ student: id, announcement: id }),
  component: showing(HomePage, function Home() {
    const { student, announcement } = homeRoute.useSearch();
    return <HomePage manifests={manifests} studentId={student} announcementId={announcement} />;
  }),
});

// One assignment for a student, or read-only for a parent (?student= is the child).
const workRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/work/$assignmentId",
  validateSearch: (search: Record<string, unknown>): { student?: string | undefined } => ({
    student: typeof search["student"] === "string" ? search["student"] : undefined,
  }),
  component: showing(WorkPage, function Work() {
    const { assignmentId } = workRoute.useParams();
    return <WorkPage assignmentId={assignmentId} studentId={workRoute.useSearch().student} />;
  }),
});

// The weekly memo (issue 481): each reader's items, and the review queue for those who review.
const memoRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/memo",
  validateSearch: z.object({ week: z.iso.date().optional().catch(undefined) }),
  component: showing(MemoPage, function Memo() {
    const { week } = memoRoute.useSearch();
    return <MemoPage key={week} initialWeek={week} />;
  }),
});

// All the news a person was sent; Home links here (issue 771).
const newsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/news",
  component: NewsPage,
});

// The places a phone's bottom menu has no room for (issue 840).
const moreRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/more",
  component: lazy(() => import("./components/more-page.tsx"), "MorePage"),
});

// Reached from the account menu, Messages and Staff Hub's preferences (issue 759).
const quietHoursRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/quiet-hours",
  component: lazy(() => import("./components/quiet-hours-page.tsx"), "QuietHoursPage"),
});

const classesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/classes",
  // ?student= is the child a parent picked, the same one as on Home (issue 800).
  validateSearch: z.object({ student: id }),
  component: showing(
    { preload: () => Promise.all([ClassesPage.preload?.(), FamilyClassesPage.preload?.()]) },
    function Classes(): ReactNode {
      const { student } = classesRoute.useSearch();
      const me = useMe();
      // Staff see their own classes, and a child of theirs only when the address names one.
      const staff = hasRole(me.person, "teacher") || hasRole(me.person, "admin");
      return staff && !me.students.some((s) => s.id === student) ? (
        <ClassesPage />
      ) : (
        <FamilyClassesPage studentId={student} />
      );
    },
  ),
});

// Everyone at school, and one student's page (issue 946). The search stays out of the address.
const studentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/students",
  validateSearch: z.object({ view: z.literal("left").optional().catch(undefined) }),
  component: showing(StudentsPage, function Students() {
    return <StudentsPage view={studentsRoute.useSearch().view} />;
  }),
});

const studentRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/students/$studentId",
  params: {
    parse: (raw) => ({ studentId: PersonId.parse(raw["studentId"]) }),
    stringify: ({ studentId }) => ({ studentId }),
  },
  component: showing(StudentPage, function Student() {
    return <StudentPage studentId={studentRoute.useParams().studentId} />;
  }),
});

const gradesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/grades",
  // Families' grades until issue 800. Old links and bookmarks open the same child and class.
  validateSearch: z.object({ student: id, class: id }),
  component: function Grades(): ReactNode {
    const search = gradesRoute.useSearch();
    const me = useMe();
    const student = me.students.find((s) => s.id === search.student) ?? me.students[0];
    return student && search.class ? (
      <Navigate
        to="/classes/$sectionId/student/$studentId"
        params={{ sectionId: search.class, studentId: student.id }}
        replace
      />
    ) : (
      <Navigate
        to="/classes"
        search={{ student: hasRole(me.person, "student") ? undefined : student?.id }}
        replace
      />
    );
  },
});

// One student's page for one class (issue 799), beside the staff's pages inside a class.
const familyClassRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/classes/$sectionId/student/$studentId",
  component: showing(FamilyClassPage, function FamilyClass() {
    const { sectionId, studentId } = familyClassRoute.useParams();
    return <FamilyClassPage sectionId={sectionId} studentId={studentId} />;
  }),
});

const gradeWorkingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/classes/$sectionId/student/$studentId/grade",
  component: showing(GradeWorkingsPage, function GradeWorkings() {
    const { sectionId, studentId } = gradeWorkingsRoute.useParams();
    return <GradeWorkingsPage sectionId={sectionId} studentId={studentId} />;
  }),
});

const unitsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/units",
  // ?student= picks a parent's child, ?class= the class shown.
  validateSearch: z.object({ student: id, class: id }),
  component: showing(FamilyUnitsPage, function Units() {
    const search = unitsRoute.useSearch();
    return <FamilyUnitsPage studentId={search.student} classId={search.class} />;
  }),
});

// A student's discussions: ?class= picks the class and ?open= one discussion (issue 196).
const studentDiscussionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/discussions",
  validateSearch: z.object({ class: id, open: id }),
  component: showing(StudentDiscussionsPage, function StudentDiscussions() {
    const search = studentDiscussionsRoute.useSearch();
    return <StudentDiscussionsPage classId={search.class} open={search.open} />;
  }),
});

const calendarRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/calendar",
  // ?event= opens one event and ?date= shows its day, so other screens can link to it.
  validateSearch: z.object({ event: id, date: z.iso.date().optional().catch(undefined) }),
  component: showing(CalendarPage, function Calendar() {
    const { event, date } = calendarRoute.useSearch();
    return <CalendarPage eventId={event} date={date} />;
  }),
});

const conferencesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/conferences",
  component: lazy(
    () => import("@school-os/module-calendar/pages/conferences.tsx"),
    "ConferencesPage",
  ),
});

const lunchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/lunch",
  component: lazy(() => import("@school-os/module-cafeteria/pages/lunch.tsx"), "LunchPage"),
});

const lunchManageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/lunch/manage",
  component: lazy(() => import("@school-os/module-cafeteria/pages/manage.tsx"), "LunchManagePage"),
});

const inboxRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/inbox",
  // ?c= is the open conversation, ?compose a new message, so phone Back and links work.
  validateSearch: z.object({
    c: id,
    message: id,
    compose: z.literal(true).optional().catch(undefined),
    // The family a new message starts with, from a student's page (issue 946).
    section: id,
    student: id,
    // Or a group whose families it goes to, from the group's page (issue 962).
    group: id,
  }),
  component: showing(InboxPage, function Inbox() {
    const { c, compose, message, section, student, group } = inboxRoute.useSearch();
    return (
      <InboxPage
        threadId={c}
        anchor={message}
        compose={compose}
        family={section && student ? { section, student } : undefined}
        groupId={group}
      />
    );
  }),
});

const staffHubRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/staff-hub",
  validateSearch: z.object({
    topic: id,
    person: id,
    message: id,
    channel: id,
    // "activity" was a tab until issue 748: an old link lands on the front page.
    view: z.enum(["activity", "all", "mentions", "alerts"]).optional().catch(undefined),
  }),
  component: showing(StaffHubPage, function Hub() {
    return <StaffHubPage {...staffHubRoute.useSearch()} />;
  }),
});

const groupsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/groups",
  component: lazy(() => import("@school-os/module-roster/pages/groups.tsx"), "GroupsPage"),
});

const groupSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/groups/settings",
  component: lazy(() => import("@school-os/module-roster/pages/groups.tsx"), "GroupSettingsPage"),
});

const GroupPage = lazy(() => import("@school-os/module-roster/pages/groups.tsx"), "GroupPage");
const groupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/groups/$groupId",
  component: showing(GroupPage, function Group() {
    const { groupId } = groupRoute.useParams();
    return <GroupPage key={groupId} groupId={groupId} />;
  }),
});

const groupAttendanceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/groups/$groupId/attendance",
  component: showing(GroupAttendancePage, function GroupAttendance() {
    return <GroupAttendancePage groupId={groupAttendanceRoute.useParams().groupId} />;
  }),
});

const projectsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects",
  validateSearch: z.object({ open: id }),
  component: showing(ProjectsPage, function Projects() {
    const { open } = projectsRoute.useSearch();
    return <ProjectsPage key={open} initialProject={open} />;
  }),
});

const surveysRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/surveys",
  component: lazy(() => import("@school-os/module-surveys/pages/surveys.tsx"), "SurveysPage"),
});

const importRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/import",
  // ?section= is the class a gradebook sent here to import from Google Classroom.
  validateSearch: z.object({ section: id }),
  component: showing(ImportPage, function Import() {
    const { section } = importRoute.useSearch();
    return <ImportPage section={section} />;
  }),
});

const exportsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/exports",
  component: lazy(() => import("@school-os/module-admin/pages/exports.tsx"), "ExportsPage"),
});

const permissionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/permissions",
  component: lazy(() => import("@school-os/module-admin/pages/permissions.tsx"), "PermissionsPage"),
});

const coverRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/cover",
  component: lazy(() => import("@school-os/module-admin/pages/cover.tsx"), "CoverPage"),
});

const webhooksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/webhooks",
  component: lazy(() => import("@school-os/module-admin/pages/webhooks.tsx"), "WebhooksPage"),
});

const feedbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/feedback",
  component: lazy(() => import("@school-os/module-admin/pages/feedback.tsx"), "FeedbackPage"),
});

const drillsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/drills",
  component: lazy(() => import("@school-os/module-admin/pages/drills.tsx"), "DrillsPage"),
});

const standardsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/standards",
  component: lazy(() => import("@school-os/module-admin/pages/standards.tsx"), "StandardsPage"),
});

const schoolSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/school-settings",
  component: lazy(
    () => import("@school-os/module-admin/pages/school-settings.tsx"),
    "SchoolSettingsPage",
  ),
});

const alertsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/alerts",
  // ?template= opens the alert on that template, for example "All clear" from Home.
  validateSearch: z.object({ template: AlertTemplate.optional().catch(undefined) }),
  component: showing(EmergencyAlertsPage, function Alerts() {
    return <EmergencyAlertsPage template={alertsRoute.useSearch().template} />;
  }),
});

// Every page inside a class shares the breadcrumb, heading and tabs. Each tab comes from its module.
const classRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/classes/$sectionId",
  params: {
    parse: (raw) => ({ sectionId: SectionId.parse(raw["sectionId"]) }),
    stringify: ({ sectionId }) => ({ sectionId }),
  },
  // Loaders start a screen's data without waiting for it, so the screen still shows its own loading.
  loader: ({ context, params }) => preloadClass(context, params.sectionId),
  component: showing(ClassLayout, function Class() {
    const { sectionId } = classRoute.useParams();
    return (
      <ClassLayout sectionId={sectionId}>
        <Outlet />
      </ClassLayout>
    );
  }),
});

/** A tab inside a class: its module page, given the class, and the data it starts on intent. */
function classTab<const P extends string>(
  path: P,
  Page: ((props: { sectionId: SectionId }) => ReactNode) & { preload?: () => unknown },
  preload?: (cache: ApiCache, sectionId: SectionId) => void,
) {
  return createRoute({
    getParentRoute: () => classRoute,
    path,
    // The class's parsed params; the generic path hides them from the type, not from the router.
    loader: ({ context, params }) => {
      if ("sectionId" in params) preload?.(context, params.sectionId);
    },
    component: showing(Page, function ClassTab() {
      const { sectionId } = classRoute.useParams();
      return <Page sectionId={sectionId} />;
    }),
  });
}

const gradeRoute = createRoute({
  getParentRoute: () => classRoute,
  path: "/assignments/$assignmentId",
  component: showing(GradePage, function Grade() {
    const { sectionId, assignmentId } = gradeRoute.useParams();
    // Its own page for each piece of work: "the next work to grade" starts on that work's first student.
    return <GradePage key={assignmentId} sectionId={sectionId} assignmentId={assignmentId} />;
  }),
});

const quizQuestionsRoute = createRoute({
  getParentRoute: () => classRoute,
  path: "/assignments/$assignmentId/questions",
  component: showing(QuizBuilderPage, function QuizQuestions() {
    const { sectionId, assignmentId } = quizQuestionsRoute.useParams();
    return <QuizBuilderPage sectionId={sectionId} assignmentId={assignmentId} />;
  }),
});

const rubricRoute = createRoute({
  getParentRoute: () => classRoute,
  path: "/assignments/$assignmentId/rubric",
  component: showing(RubricBuilderPage, function RubricBuilder() {
    const { sectionId, assignmentId } = rubricRoute.useParams();
    return <RubricBuilderPage sectionId={sectionId} assignmentId={assignmentId} />;
  }),
});

// ?open= shows one discussion, so a link can point straight at it.
const discussionsRoute = createRoute({
  getParentRoute: () => classRoute,
  path: "/discussions",
  validateSearch: z.object({ open: id }),
  component: showing(DiscussionsPage, function Discussions() {
    const { sectionId } = classRoute.useParams();
    return <DiscussionsPage sectionId={sectionId} open={discussionsRoute.useSearch().open} />;
  }),
});

const routeTree = rootRoute.addChildren([
  homeRoute,
  workRoute,
  memoRoute,
  newsRoute,
  moreRoute,
  quietHoursRoute,
  classesRoute,
  studentsRoute,
  studentRoute,
  calendarRoute,
  conferencesRoute,
  lunchRoute,
  lunchManageRoute,
  inboxRoute,
  staffHubRoute,
  projectsRoute,
  groupsRoute,
  groupSettingsRoute,
  groupRoute,
  surveysRoute,
  groupAttendanceRoute,
  gradesRoute,
  familyClassRoute,
  gradeWorkingsRoute,
  unitsRoute,
  studentDiscussionsRoute,
  importRoute,
  exportsRoute,
  permissionsRoute,
  coverRoute,
  webhooksRoute,
  feedbackRoute,
  drillsRoute,
  standardsRoute,
  schoolSettingsRoute,
  alertsRoute,
  classRoute.addChildren([
    classTab(
      "/",
      lazy(() => import("@school-os/module-gradebook/pages/glance.tsx"), "GlancePage"),
    ),
    classTab(
      "/announcements",
      lazy(() => import("@school-os/module-roster/pages/announcements.tsx"), "AnnouncementsPage"),
    ),
    classTab(
      "/syllabus",
      lazy(() => import("@school-os/module-units/pages/syllabus.tsx"), "ClassSyllabusPage"),
    ),
    classTab(
      "/units",
      lazy(() => import("@school-os/module-units/pages/class-units.tsx"), "ClassUnitsPage"),
    ),
    classTab(
      "/units/coverage",
      lazy(() => import("@school-os/module-standards/pages/coverage.tsx"), "ClassCoveragePage"),
    ),
    classTab(
      "/assignments",
      lazy(() => import("@school-os/module-roster/pages/assignments.tsx"), "AssignmentsPage"),
      preloadAssignments,
    ),
    gradeRoute,
    quizQuestionsRoute,
    rubricRoute,
    discussionsRoute,
    classTab(
      "/grades",
      lazy(() => import("@school-os/module-gradebook/pages/gradebook.tsx"), "GradebookPage"),
      preloadGradebook,
    ),
    classTab(
      "/attendance",
      lazy(() => import("@school-os/module-attendance/pages/attendance.tsx"), "AttendancePage"),
      preloadAttendance,
    ),
    classTab(
      "/people",
      lazy(() => import("@school-os/module-roster/pages/roster.tsx"), "RosterPage"),
    ),
  ]),
]);

/**
 * The app's router. `cache` is the query cache route loaders warm. `history` is the browser's
 * unless a test gives its own.
 */
export function createAppRouter(cache: ApiCache, history?: RouterHistory) {
  return createRouter({
    routeTree,
    context: cache,
    ...(history && { history }),
    // Hovering, focusing or touching a link fetches its screen's code and starts its data.
    defaultPreload: "intent",
    // Loaders only start queries; TanStack Query decides what is fresh, so the router never caches.
    defaultPreloadStaleTime: 0,
    // Every route below the root fails on its own, inside the shell, so the sidebar keeps working.
    defaultErrorComponent: ScreenError,
    defaultNotFoundComponent: NotFound,
    // A page whose code is still downloading after a second (slow network, no hover first) shows
    // placeholder rows instead of leaving the old screen up with no sign of progress.
    defaultPendingComponent: () => <ListSkeleton rows={6} />,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
