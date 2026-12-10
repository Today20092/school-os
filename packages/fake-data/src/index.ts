// Generated people only. Never load real student, parent or staff data (AGENTS.md).
import { implement, ORPCError, createRouterClient } from "@orpc/server";
import {
  hasRole,
  isOffice,
  isPrincipal,
  isPrivateEndpoint,
  letterFor,
  limitsCustody,
  periodOn,
  postedAs,
  TAKE_WINDOW_DAYS,
  TAKE_WINDOW_MESSAGE,
  weightedPercent,
} from "@school-os/contract";
import {
  applyMove,
  PersonId,
  canAnnounce,
  canChangeAnnouncement,
  canMarkUrgent,
  contract,
  gradeChange,
  handsInOnline,
  heldResult,
  smsSegments,
  type Assignment,
  type LineItem,
  type Result,
  type WorkAttachment,
  wordCount,
  WebhookEvent,
  type WebhookEndpoint,
  type WebhookEventType,
  type SectionId,
  type FeedSettings,
} from "@school-os/contract";
import {
  importPlanFor,
  planPermissionChange,
  proposeFamilies,
  readRows,
  type Person,
} from "@school-os/contract";
import { buildOneRoster } from "@school-os/contract";
import { webhookHeaders } from "./webhooks.ts";
import { DEMO, addDays, generateDataset, type Dataset } from "./generate.ts";

import { type FeedEvent, toICalendar } from "@school-os/contract";

// shortcut: a fixed host for feed UIDs; the real server uses the school's own domain.
const FEED_HOST = "school-os.example";

export { DEMO, TODAY, generateDataset, type Dataset } from "./generate.ts";
import type {
  Announcement,
  AnnouncementCard,
  AttendanceStatus,
  Audience,
  Person as NewPerson,
  Section,
  ApiClient,
  CalendarEvent,
  Project,
  Person as SchoolPerson,
  RecipientClass,
  Thread,
  ThreadWithPeople,
} from "@school-os/contract";

export type FakeContext = { viewerId: string };

// shortcut: delivery outcomes are made up from each guardian's id; the SMS adapter reports real ones (#23).
const outcome = (id: string) => {
  const h = Array.from(id).reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 997, 7);
  return h % 41 === 0 ? "optedOut" : h % 53 === 0 ? "failed" : "delivered";
};

/** Rules and helpers the admin screens share: who may act, alerts' reach, and webhook delivery. */
function adminArea(db: Dataset) {
  // Who may see what (ADR 0007, #26). Principal can do everything; the real server enforces the same rules.
  const allow = (ok: boolean, person: NewPerson) => {
    if (!ok) throw new ORPCError("FORBIDDEN");
    return person;
  };
  const stamp = () => `${db.today}T${new Date().toTimeString().slice(0, 8)}`;
  // Secrets stay out of the dataset, as they would stay out of API responses.
  const secrets = new Map<string, string>();

  /**
   * Signs and "sends" one event to an endpoint and logs the delivery (#34).
   * shortcut: nothing leaves the browser; any URL containing "fail" fails. The real sender
   * posts from an outbox and retries with nextRetry() in webhooks.ts.
   */
  async function deliver(
    endpoint: WebhookEndpoint,
    event: WebhookEventType,
    data: Record<string, string>,
    test: boolean,
  ) {
    const at = stamp();
    const body = JSON.stringify({ type: event, timestamp: at, data });
    const id = `msg_${db.webhookDeliveries.length + 1}_${Date.now().toString(36)}`;
    const headers = await webhookHeaders(
      [secrets.get(endpoint.id) ?? ""],
      id,
      Math.floor(Date.now() / 1000),
      body,
    );
    const failed = endpoint.url.includes("fail");
    const delivery = {
      id,
      schoolId: db.school.id,
      endpointId: endpoint.id,
      event,
      at,
      test,
      status: failed ? ("failed" as const) : ("delivered" as const),
      responseCode: failed ? 500 : 200,
      headers,
      body,
    };
    db.webhookDeliveries.push(delivery);
    return delivery;
  }

  return {
    principalOnly: (person: NewPerson) => allow(isPrincipal(person), person),
    officeOrPrincipal: (person: NewPerson) => allow(isOffice(person), person),
    stamp,
    secrets,
    deliver,
    endpoint(id: string) {
      const endpoint = db.webhookEndpoints.find((e) => e.id === id);
      if (!endpoint) throw new ORPCError("NOT_FOUND");
      return endpoint;
    },
    /** Sends an event to every unpaused endpoint subscribed to it. */
    async emit(event: WebhookEventType, data: Record<string, string>) {
      for (const endpoint of db.webhookEndpoints)
        if (!endpoint.paused && endpoint.events.includes(event))
          await deliver(endpoint, event, data, false);
    },
    /** Every family and the mobile phones an alert would go to. */
    alertReach: () =>
      db.families.map((f) => ({
        id: f.id,
        name: f.name,
        phones: f.guardianIds
          .filter((id) => db.guardianships.some((g) => g.guardianId === id && g.receivesNotices))
          .map((id) => db.people.find((p) => p.id === id))
          .filter((g) => g?.phone)
          .map((g) => ({ outcome: outcome(g!.id) })),
      })),
  };
}

/**
 * The contract answered from memory. `core` follows the viewer (View as); the older procedures
 * still answer as the fake teacher until each area moves to the new model.
 */
export function createFakeRouter(db: Dataset = generateDataset()) {
  const os = implement(contract).$context<FakeContext>();
  const viewer = ({ viewerId }: FakeContext) => {
    const person = db.people.find((p) => p.id === viewerId);
    if (!person) throw new ORPCError("UNAUTHORIZED");
    return person;
  };
  const guardianshipsOf = (guardianId: PersonId) =>
    db.guardianships.filter((g) => g.guardianId === guardianId);
  const childrenOf = (guardianId: PersonId) => {
    const ids = new Set(guardianshipsOf(guardianId).map((g) => g.studentId));
    return db.people.filter((p) => ids.has(p.id));
  };
  /** Students with a custody limit on any guardianship: staff ask the office. */
  const custodyLimited = new Set(db.guardianships.filter(limitsCustody).map((g) => g.studentId));
  const admin = adminArea(db);
  const isStaff = (p: NewPerson) => hasRole(p, "teacher") || hasRole(p, "admin");
  /** Projects are staff work: parents and students never reach them (#31). */
  const staffOnly = (context: FakeContext) => {
    const person = viewer(context);
    if (!isStaff(person)) throw new ORPCError("FORBIDDEN");
    return person;
  };
  const staffMember = (id: string) => {
    const person = db.people.find((p) => p.id === id);
    if (!person || !isStaff(person))
      throw new ORPCError("BAD_REQUEST", { message: "The owner must be staff." });
    return person;
  };
  const editableProject = (context: FakeContext, id: string) => {
    const actor = staffOnly(context);
    const project = db.projects.find((p) => p.id === id);
    if (!project) throw new ORPCError("NOT_FOUND");
    const involved = project.ownerId === actor.id || project.helperIds.includes(actor.id);
    if (!involved && !isPrincipal(actor)) throw new ORPCError("FORBIDDEN");
    return project;
  };
  // The school's fixed "today" with the real clock time, so new changes sort after the seeded ones.
  const stamp = () => `${db.today}T${new Date().toTimeString().slice(0, 8)}`;
  const personById = (id: string) => db.people.find((p) => p.id === id)!;
  const byName = (a: NewPerson, b: NewPerson) =>
    a.familyName.localeCompare(b.familyName) ||
    a.givenName.localeCompare(b.givenName) ||
    a.id.localeCompare(b.id);
  const fullName = (p: NewPerson) => `${p.givenName} ${p.familyName}`;
  const teachesSection = (section: Section, personId: PersonId) =>
    section.teacherIds.includes(personId);
  /**
   * Can this viewer see this student's classes and attendance, or with "grades" their grades and
   * work? Billing can't (#26); a guardian without seesGrades can't read grades.
   */
  const assertCanSeeStudent = (context: FakeContext, studentId: PersonId, what?: "grades") => {
    const viewing = viewer(context);
    const ok =
      (hasRole(viewing, "student") && viewing.id === studentId) ||
      (hasRole(viewing, "parent") &&
        guardianshipsOf(viewing.id).some(
          (g) => g.studentId === studentId && (what !== "grades" || g.seesGrades),
        )) ||
      (hasRole(viewing, "teacher") &&
        db.sections.some(
          (s) => teachesSection(s, viewing.id) && s.studentIds.includes(studentId),
        )) ||
      isOffice(viewing);
    if (!ok) throw new ORPCError("FORBIDDEN");
    return viewing;
  };
  /**
   * How the viewer sees a student's grades and work (docs/privacy.md): the student and their
   * guardians with seesGrades see every class, posted scores only, even a guardian who also teaches
   * (issue 119); Principal and Office every class with held scores; a teacher only the classes they
   * teach (issue 121: cover teachers see no work).
   */
  const studentWork = (context: FakeContext, studentId: PersonId) => {
    const viewing = viewer(context);
    const own = db.sections.filter((s) => s.studentIds.includes(studentId));
    const guardian = hasRole(viewing, "parent")
      ? guardianshipsOf(viewing.id).find((g) => g.studentId === studentId)
      : undefined;
    if ((hasRole(viewing, "student") && viewing.id === studentId) || guardian?.seesGrades)
      return { viewing, seesHeld: false, sections: own };
    if (!guardian && isOffice(viewing)) return { viewing, seesHeld: true, sections: own };
    const taught =
      !guardian && hasRole(viewing, "teacher")
        ? own.filter((s) => teachesSection(s, viewing.id))
        : [];
    if (!taught.length) throw new ORPCError("FORBIDDEN");
    return { viewing, seesHeld: true, sections: taught };
  };
  const within = (from: string, to: string | null) => from <= db.today && (!to || db.today <= to);
  /** A substitute covering this class today (issue 121). */
  const coversSection = (section: Section, personId: string) =>
    db.coverGrants.some(
      (g) => g.sectionId === section.id && g.teacherId === personId && within(g.startsOn, g.endsOn),
    );
  /** Students enrolled today: the register. Past students stay in `studentIds` for their results. */
  const onRegister = (section: Section) =>
    section.studentIds.filter((studentId) => {
      const e = db.enrolments.find((x) => x.sectionId === section.id && x.studentId === studentId);
      return !e || within(e.startsOn, e.endsOn);
    });
  /**
   * A class the viewer teaches, or any class for the principal; the office may read but not grade (#26).
   * A cover teacher reaches only the roster and register, and only during the cover (issue 121).
   */
  const sectionFor = (
    context: FakeContext,
    sectionId: string,
    action: "read" | "grade" | "register" = "read",
  ) => {
    const viewing = viewer(context);
    const section = db.sections.find((s) => s.id === sectionId);
    if (!section) throw new ORPCError("NOT_FOUND");
    const allowed =
      action === "grade"
        ? isPrincipal(viewing)
        : isOffice(viewing) || (action === "register" && coversSection(section, viewing.id));
    if (!teachesSection(section, viewing.id) && !allowed) throw new ORPCError("FORBIDDEN");
    return section;
  };
  /** Staff who are also parents never use staff powers on their own child's record (docs/privacy.md, issue 119). */
  const assertNotOwnChild = (context: FakeContext, studentId: string) => {
    if (childrenOf(viewer(context).id).some((c) => c.id === studentId))
      throw new ORPCError("FORBIDDEN");
  };
  /** A class whose discussions this viewer may read and join: its teachers, the office and principal, and its students. */
  const discussionSection = (context: FakeContext, sectionId: string) => {
    const viewing = viewer(context);
    const section = db.sections.find((s) => s.id === sectionId);
    if (!section) throw new ORPCError("NOT_FOUND");
    if (hasRole(viewing, "student") && section.studentIds.includes(viewing.id)) return section;
    return sectionFor(context, sectionId);
  };
  const openDiscussion = (context: FakeContext, id: string) => {
    const discussion = db.discussions.find((d) => d.id === id);
    if (!discussion) throw new ORPCError("NOT_FOUND");
    discussionSection(context, discussion.sectionId);
    return discussion;
  };
  /** Today's grading period, or the one asked for (issue 129). */
  const periodIdOf = (gradingPeriodId?: string) =>
    gradingPeriodId ?? periodOn(db.school.gradingPeriods, db.today)?.id;
  /** Categories, work and results of one class; only one grading period's work if given. */
  const bookOf = (section: Section, gradingPeriodId?: string) => {
    const categories = db.categories.filter((c) => c.sectionId === section.id);
    const lineItems = db.lineItems
      .filter(
        (li) =>
          li.sectionId === section.id &&
          (!gradingPeriodId || li.gradingPeriodId === gradingPeriodId),
      )
      .sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.id.localeCompare(b.id));
    const itemIds = new Set(lineItems.map((li) => li.id));
    const results = db.results.filter((r) => itemIds.has(r.lineItemId));
    return { categories, lineItems, results };
  };
  // Assignment details beyond the line item (issue 128). Seeded work is handed in online and posted.
  const assignmentMeta = new Map<
    string,
    { attachments: WorkAttachment[]; submission: Assignment["submission"]; posted: boolean }
  >();
  const submissions = db.submissions;
  const assignmentOf = (lineItem: LineItem): Assignment => ({
    lineItem,
    ...(assignmentMeta.get(lineItem.id) ?? { attachments: [], submission: "online", posted: true }),
  });
  const lineItemFor = (id: string) => {
    const item = db.lineItems.find((li) => li.id === id);
    if (!item) throw new ORPCError("NOT_FOUND");
    return item;
  };
  const submissionOf = (lineItemId: string, studentId: PersonId) =>
    submissions.find((x) => x.lineItemId === lineItemId && x.studentId === studentId) ?? null;
  const resultOf = (lineItemId: string, studentId: PersonId) =>
    db.results.find((r) => r.lineItemId === lineItemId && r.studentId === studentId) ?? null;
  const resultFor = (lineItemId: string, studentId: PersonId) => {
    let result = resultOf(lineItemId, studentId);
    if (!result) {
      result = {
        id: `${lineItemId}-${studentId}`,
        schoolId: db.school.id,
        lineItemId,
        studentId,
        status: "notSubmitted",
        score: null,
        submittedAt: null,
        gradedAt: null,
      } satisfies Result;
      db.results.push(result);
    }
    return result;
  };
  /** Students and sections an announcement or event can reach for this viewer. */
  const reach = (context: FakeContext, studentId?: PersonId) => {
    const viewing = viewer(context);
    if (studentId) assertCanSeeStudent(context, studentId);
    const students = studentId
      ? [personById(studentId)]
      : hasRole(viewing, "parent")
        ? childrenOf(viewing.id)
        : hasRole(viewing, "student")
          ? [viewing]
          : [];
    const sectionIds = new Set(
      db.sections
        .filter(
          (s) =>
            teachesSection(s, viewing.id) || students.some((st) => s.studentIds.includes(st.id)),
        )
        .map((s) => s.id),
    );
    // Admins see everything school-wide, unless they ask about one student.
    return { students, sectionIds, everything: hasRole(viewing, "admin") && !studentId };
  };
  const audienceIncludes = (audience: Audience, students: NewPerson[], sectionIds: Set<string>) => {
    if (audience.scope === "school") return true;
    if (audience.scope === "grade")
      return students.some((s) => s.gradeLevel === audience.gradeLevel);
    return sectionIds.has(audience.sectionId);
  };
  const sectionIdOf = (audience: Audience) =>
    audience.scope === "section" ? audience.sectionId : undefined;
  /** The viewer, if they may post to this audience (canAnnounce). */
  const postableAudience = (context: FakeContext, audience: Audience) => {
    const person = viewer(context);
    const section = db.sections.find((s) => s.id === sectionIdOf(audience));
    if (audience.scope === "section" && !section) throw new ORPCError("FORBIDDEN");
    if (!canAnnounce(person, audience, section)) throw new ORPCError("FORBIDDEN");
    return person;
  };
  const changeableAnnouncement = (context: FakeContext, id: string) => {
    const actor = viewer(context);
    const announcement = db.announcements.find((a) => a.id === id);
    if (!announcement) throw new ORPCError("NOT_FOUND");
    if (!canChangeAnnouncement(actor, announcement)) throw new ORPCError("FORBIDDEN");
    return { actor, announcement };
  };
  /** Who sent it, as readers see it: the office by role on school and grade notices. */
  const announcementCard = (a: Announcement): AnnouncementCard => {
    const author = personById(a.authorId);
    const signedAs = postedAs(author, a.audience);
    return {
      ...a,
      author: {
        givenName: author.givenName,
        familyName: author.familyName,
        arabicName: author.arabicName,
      },
      postedAs: signedAs,
      courseName: db.sections.find((s) => s.id === sectionIdOf(a.audience))?.courseName,
    };
  };
  /** Calendar events this viewer sees on school dates from..to, both inclusive. */
  const eventsFor = (context: FakeContext, from: string, to: string, studentId?: PersonId) => {
    const person = viewer(context);
    const { students, sectionIds, everything } = reach(context, studentId);
    return db.events
      .filter((e) => e.endsAt.slice(0, 10) >= from && e.startsAt.slice(0, 10) <= to)
      .filter((e) =>
        e.ownerId !== undefined
          ? e.ownerId === person.id && !studentId
          : // Project due dates are staff work (#31).
            e.kind === "project"
            ? isStaff(person) && !studentId
            : // The office sees school and grade events, not every class test.
              (everything && e.audience.scope !== "section") ||
              audienceIncludes(e.audience, students, sectionIds),
      )
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  };
  // shortcut: a made-up host and no feed served at the link yet (#36).
  const feedTokens = new Map<string, string>();
  let feedSettings: FeedSettings = { enabled: true, offForRoles: [], publicFeed: false };
  // One token per person and feed: their own (no class) or one class they are in.
  const feedLink = (context: FakeContext, sectionId?: SectionId, reset = false) => {
    const person = viewer(context);
    if (!feedSettings.enabled || person.roles.some((r) => feedSettings.offForRoles.includes(r)))
      throw new ORPCError("FORBIDDEN");
    if (sectionId) {
      if (!db.sections.some((s) => s.id === sectionId)) throw new ORPCError("NOT_FOUND");
      if (!reach(context).sectionIds.has(sectionId)) throw new ORPCError("FORBIDDEN");
    }
    const key = `${person.id}:${sectionId ?? ""}`;
    if (reset || !feedTokens.has(key)) feedTokens.set(key, crypto.randomUUID().replaceAll("-", ""));
    return {
      schoolId: db.school.id,
      url: `https://calendar.school-os.example/feed/${feedTokens.get(key)}.ics`,
    };
  };
  const principalOnly = (context: FakeContext) => {
    if (!isPrincipal(viewer(context))) throw new ORPCError("FORBIDDEN");
  };

  return os.router({
    core: {
      me: os.core.me.handler(({ context }) => {
        const person = viewer(context);
        const students = hasRole(person, "parent")
          ? childrenOf(person.id)
          : hasRole(person, "student")
            ? [person]
            : [];
        return { person, school: db.school, students, today: db.today };
      }),
      viewers: os.core.viewers.handler(() =>
        Object.values(DEMO).flatMap((id) => db.people.filter((p) => p.id === id)),
      ),
      setLanguage: os.core.setLanguage.handler(({ context, input }) => {
        viewer(context).language = input.language;
        return { ok: true };
      }),
      permissions: os.core.permissions.handler(({ context }) => {
        admin.principalOnly(viewer(context));
        return {
          admins: db.people.filter((p) => hasRole(p, "admin")),
          log: db.auditLog
            .filter((e) => e.action === "permissions.changed" || e.action === "cover.granted")
            .reverse(),
        };
      }),
      setPermissions: os.core.setPermissions.handler(({ context, input }) => {
        const actor = admin.principalOnly(viewer(context));
        const plan = planPermissionChange(db.people, actor.id, input.personId, input.permissions);
        if (!plan.ok) throw new ORPCError(plan.code, plan.message ? { message: plan.message } : {});
        const person = db.people.find((p) => p.id === input.personId)!;
        if (!plan.changed) return person;
        db.auditLog.push({
          id: `audit-${db.auditLog.length + 1}`,
          schoolId: db.school.id,
          at: admin.stamp(),
          actorId: actor.id,
          action: "permissions.changed",
          subjectId: person.id,
          before: plan.before,
          after: plan.after,
        });
        // shortcut: nobody is told by email yet, here or on the server (#26).
        person.permissions = plan.after;
        return person;
      }),
      sections: os.core.sections.handler(({ context, input }) => {
        const viewing = viewer(context);
        const { studentId } = input;
        if (studentId) {
          assertCanSeeStudent(context, studentId);
          return db.sections.filter((s) => s.studentIds.includes(studentId));
        }
        // Billing sees no class lists (docs/privacy.md).
        if (isOffice(viewing)) return db.sections;
        return db.sections.filter(
          (s) =>
            teachesSection(s, viewing.id) ||
            coversSection(s, viewing.id) ||
            s.studentIds.includes(viewing.id),
        );
      }),
      roster: os.core.roster.handler(({ context, input }) =>
        onRegister(sectionFor(context, input.sectionId, "register"))
          .map((id) => ({
            ...personById(id),
            ...(custodyLimited.has(id) && { custody: "askOffice" as const }),
          }))
          .sort((a, b) => a.familyName.localeCompare(b.familyName)),
      ),
      grantCover: os.core.grantCover.handler(({ context, input }) => {
        const actor = admin.officeOrPrincipal(viewer(context));
        const section = db.sections.find((s) => s.id === input.sectionId);
        const teacher = db.people.find((p) => p.id === input.teacherId);
        if (!section) throw new ORPCError("NOT_FOUND");
        if (!teacher || !hasRole(teacher, "teacher"))
          throw new ORPCError("BAD_REQUEST", { message: "Cover goes to a teacher." });
        const grant = {
          id: `cover-${db.coverGrants.length + 1}`,
          schoolId: db.school.id,
          ...input,
          grantedBy: actor.id,
        };
        db.coverGrants.push(grant);
        db.auditLog.push({
          id: `audit-${db.auditLog.length + 1}`,
          schoolId: db.school.id,
          at: admin.stamp(),
          actorId: actor.id,
          action: "cover.granted",
          subjectId: teacher.id,
          sectionId: section.id,
          startsOn: input.startsOn,
          endsOn: input.endsOn,
        });
        return grant;
      }),
      teachers: os.core.teachers.handler(({ context }) => {
        admin.officeOrPrincipal(viewer(context));
        return db.people
          .filter((p) => hasRole(p, "teacher"))
          .toSorted(
            (x, y) =>
              x.familyName.localeCompare(y.familyName) || x.givenName.localeCompare(y.givenName),
          );
      }),
      // shortcut: the fake school sends no notices and keeps no devices; the server does (issue 124).
      inbox: os.core.inbox.handler(({ context }) => {
        viewer(context);
        return [];
      }),
      savePushSubscription: os.core.savePushSubscription.handler(({ context }) => {
        viewer(context);
        return { ok: true };
      }),
    },
    gradebook: {
      studentGrades: os.gradebook.studentGrades.handler(({ context, input }) => {
        const view = studentWork(context, input.studentId);
        return view.sections.map((section) => {
          const book = bookOf(section, periodIdOf(input.gradingPeriodId));
          const { categories, lineItems } = book;
          const results = book.results.filter((r) => r.studentId === input.studentId);
          // Students and parents see held work only once the teacher posts it; missing work still shows.
          const posted = view.seesHeld
            ? results
            : results.filter((r) => assignmentOf(lineItemFor(r.lineItemId)).posted);
          const percent = weightedPercent(categories, lineItems, posted);
          const recent = posted
            .filter((r) => r.gradedAt)
            .sort(
              (a, b) =>
                b.gradedAt!.localeCompare(a.gradedAt!) || a.lineItemId.localeCompare(b.lineItemId),
            )
            .slice(0, 3)
            .map((result) => ({
              result,
              lineItem: lineItems.find((li) => li.id === result.lineItemId)!,
            }));
          return {
            section,
            teacherNames: section.teacherIds.map((id) => fullName(personById(id))),
            percent,
            letter: letterFor(percent, db.school.scoreScale),
            missingCount: results.filter((r) => r.status === "missing").length,
            recent,
          };
        });
      }),
      section: os.gradebook.section.handler(({ context, input }) => {
        const section = sectionFor(context, input.sectionId);
        const { categories, lineItems, results } = bookOf(
          section,
          periodIdOf(input.gradingPeriodId),
        );
        const students = section.studentIds.map(personById).sort(byName);
        const averages = Object.fromEntries(
          students.map((s) => [
            s.id,
            weightedPercent(
              categories,
              lineItems,
              results.filter((r) => r.studentId === s.id),
            ),
          ]),
        );
        return { section, categories, lineItems, students, results, averages };
      }),
      setResult: os.gradebook.setResult.handler(({ context, input }) => {
        const item = db.lineItems.find((li) => li.id === input.lineItemId);
        if (!item) throw new ORPCError("NOT_FOUND");
        const section = sectionFor(context, item.sectionId, "grade");
        if (!section.studentIds.includes(input.studentId)) throw new ORPCError("NOT_FOUND");
        assertNotOwnChild(context, input.studentId);
        const now = `${db.today}T${new Date().toTimeString().slice(0, 8)}`;
        let result = db.results.find(
          (r) => r.lineItemId === item.id && r.studentId === input.studentId,
        );
        if (!result) {
          result = {
            id: `${item.id}-${input.studentId}`,
            schoolId: db.school.id,
            lineItemId: item.id,
            studentId: input.studentId,
            status: "notSubmitted",
            score: null,
            submittedAt: null,
            gradedAt: null,
          };
          db.results.push(result);
        }
        const { comment, ...change } = gradeChange(result, input, now);
        Object.assign(result, change);
        if (comment) result.comment = comment;
        else delete result.comment;
        return result;
      }),
      trend: os.gradebook.trend.handler(({ context, input }) => {
        const view = studentWork(context, input.studentId);
        return view.sections.map((section) => {
          const { categories, lineItems, results } = bookOf(section, periodIdOf());
          const own = results.filter(
            (r) =>
              r.studentId === input.studentId &&
              (view.seesHeld || assignmentOf(lineItemFor(r.lineItemId)).posted),
          );
          // Missing work counts from its due date; graded work from when it was graded.
          const dateOf = (r: (typeof own)[number]) =>
            r.status === "missing"
              ? lineItems.find((li) => li.id === r.lineItemId)!.dueAt.slice(0, 10)
              : r.gradedAt?.slice(0, 10);
          const dates = [...new Set(own.map(dateOf).filter((d): d is string => Boolean(d)))].sort();
          const points = dates.flatMap((date) => {
            const p = weightedPercent(
              categories,
              lineItems,
              own.filter((r) => (dateOf(r) ?? "9999") <= date),
            );
            return p === null ? [] : [{ date, percent: p }];
          });
          return { sectionId: section.id, points };
        });
      }),
      glance: os.gradebook.glance.handler(({ context, input }) => {
        const section = sectionFor(context, input.sectionId);
        const { categories, lineItems, results } = bookOf(section, periodIdOf());
        const perStudent = section.studentIds
          .map(personById)
          .sort(byName)
          .map((student) => {
            const own = results.filter((r) => r.studentId === student.id);
            return {
              student,
              percent: weightedPercent(categories, lineItems, own),
              missing: own.filter((r) => r.status === "missing").length,
            };
          });
        const distribution = db.school.scoreScale.map(({ label }) => ({
          letter: label,
          count: perStudent.filter((s) => letterFor(s.percent, db.school.scoreScale) === label)
            .length,
        }));
        const struggling = perStudent
          .filter((s) => (s.percent !== null && s.percent < 75) || s.missing >= 2)
          .sort((a, b) => (a.percent ?? 100) - (b.percent ?? 100));
        const hardest = lineItems
          .flatMap((lineItem) => {
            const scored = results.filter((r) => r.lineItemId === lineItem.id && r.score !== null);
            if (scored.length === 0) return [];
            const total = scored.reduce((n, r) => n + r.score!, 0);
            return [
              { lineItem, averagePercent: (total / scored.length / lineItem.pointsPossible) * 100 },
            ];
          })
          .sort((a, b) => a.averagePercent - b.averagePercent)
          .slice(0, 3)
          .map((x) => ({ ...x, averagePercent: Math.round(x.averagePercent) }));
        const missingByItem = lineItems
          .map((lineItem) => ({
            lineItem,
            missing: results.filter((r) => r.lineItemId === lineItem.id && r.status === "missing")
              .length,
          }))
          .filter((x) => x.missing > 0)
          .sort((a, b) => b.missing - a.missing);
        return { section, distribution, struggling, hardest, missingByItem };
      }),
    },
    assignments: {
      todo: os.assignments.todo.handler(({ context, input }) => {
        const view = studentWork(context, input.studentId);
        const horizon = addDays(db.today, 14);
        return db.results
          .filter((r) => r.studentId === input.studentId)
          .flatMap((result) => {
            const lineItem = db.lineItems.find((li) => li.id === result.lineItemId)!;
            const section = view.sections.find((s) => s.id === lineItem.sectionId);
            return section ? [{ result, lineItem, section }] : [];
          })
          .map(({ result, lineItem, section }) => {
            const due = lineItem.dueAt.slice(0, 10);
            const turnedIn = result.status !== "notSubmitted" && result.status !== "missing";
            const state = turnedIn
              ? "done"
              : due < db.today
                ? "overdue"
                : due === db.today
                  ? "dueToday"
                  : "upcoming";
            // Students and parents see held scores only once posted.
            const shown =
              view.seesHeld || assignmentOf(lineItem).posted ? result : heldResult(result);
            return { lineItem, section, result: shown, state } as const;
          })
          .filter((t) =>
            t.state === "overdue"
              ? t.result.status === "missing"
              : t.lineItem.dueAt.slice(0, 10) >= db.today &&
                t.lineItem.dueAt.slice(0, 10) <= horizon,
          )
          .sort(
            (a, b) =>
              a.lineItem.dueAt.localeCompare(b.lineItem.dueAt) ||
              a.lineItem.id.localeCompare(b.lineItem.id),
          );
      }),
      toGrade: os.assignments.toGrade.handler(({ context }) => {
        const viewing = viewer(context);
        return db.sections
          .filter((s) => teachesSection(s, viewing.id))
          .flatMap((section) =>
            db.lineItems
              .filter((li) => li.sectionId === section.id)
              .map((lineItem) => ({
                lineItem,
                section,
                waiting: db.results.filter(
                  (r) =>
                    r.lineItemId === lineItem.id &&
                    r.status === "submitted" &&
                    lineItem.dueAt.slice(0, 10) <= db.today,
                ).length,
              })),
          )
          .filter((x) => x.waiting > 0)
          .sort(
            (a, b) =>
              a.lineItem.dueAt.localeCompare(b.lineItem.dueAt) ||
              a.lineItem.id.localeCompare(b.lineItem.id),
          );
      }),
      list: os.assignments.list.handler(({ context, input }) => {
        const section = sectionFor(context, input.sectionId);
        const { categories, lineItems, results } = bookOf(section);
        const done = new Set(["submitted", "graded", "late"]);
        // Only students on today's register count, so "turned in" never exceeds the class size.
        const register = new Set(onRegister(section));
        return {
          categories,
          students: register.size,
          assignments: lineItems.toReversed().map((li) => ({
            assignment: assignmentOf(li),
            turnedIn: results.filter(
              (r) => r.lineItemId === li.id && done.has(r.status) && register.has(r.studentId),
            ).length,
          })),
        };
      }),
      get: os.assignments.get.handler(({ context, input }) => {
        const viewing = viewer(context);
        const lineItem = lineItemFor(input.assignmentId);
        const section = db.sections.find((s) => s.id === lineItem.sectionId)!;
        const assignment = assignmentOf(lineItem);
        const studentId = input.studentId ?? (hasRole(viewing, "student") ? viewing.id : undefined);
        if (!studentId) {
          sectionFor(context, section.id);
          return { assignment, section, submission: null, result: null };
        }
        const view = studentWork(context, studentId);
        if (!section.studentIds.includes(studentId)) throw new ORPCError("NOT_FOUND");
        if (!view.sections.includes(section)) throw new ORPCError("FORBIDDEN");
        const result = resultOf(lineItem.id, studentId);
        return {
          assignment,
          section,
          submission: submissionOf(lineItem.id, studentId),
          // Staff see held scores; students and parents only once posted.
          result: result && !view.seesHeld && !assignment.posted ? heldResult(result) : result,
        };
      }),
      save: os.assignments.save.handler(({ context, input }) => {
        const section = sectionFor(context, input.sectionId, "grade");
        if (!db.categories.some((c) => c.id === input.categoryId && c.sectionId === section.id))
          throw new ORPCError("BAD_REQUEST", { message: "Pick one of the class's categories." });
        const { id, attachments, submission, ...fields } = input;
        const due = input.dueAt.slice(0, 10);
        const periods = db.school.gradingPeriods;
        const gradingPeriodId = (
          periods.find((p) => p.startsOn <= due && due <= p.endsOn) ?? periods.at(-1)!
        ).id;
        let lineItem: LineItem;
        if (id) {
          lineItem = lineItemFor(id);
          if (lineItem.sectionId !== section.id) throw new ORPCError("NOT_FOUND");
          Object.assign(lineItem, fields, { gradingPeriodId });
        } else {
          lineItem = {
            id: `assignment-${crypto.randomUUID()}`,
            schoolId: db.school.id,
            ...fields,
            gradingPeriodId,
            assignedAt: stamp(),
            source: "assignments",
          };
          db.lineItems.push(lineItem);
        }
        // New work starts held; editing keeps what the teacher chose.
        const posted = id ? assignmentOf(lineItem).posted : false;
        assignmentMeta.set(lineItem.id, { attachments, submission, posted });
        return assignmentOf(lineItem);
      }),
      submit: os.assignments.submit.handler(({ context, input }) => {
        const viewing = viewer(context);
        const lineItem = lineItemFor(input.assignmentId);
        const section = db.sections.find((s) => s.id === lineItem.sectionId)!;
        // Students from grade 6, enrolled in the class today (issue 128).
        if (
          !hasRole(viewing, "student") ||
          !handsInOnline(viewing) ||
          !onRegister(section).includes(viewing.id)
        )
          throw new ORPCError("FORBIDDEN");
        const assignment = assignmentOf(lineItem);
        if (assignment.submission !== "online")
          throw new ORPCError("BAD_REQUEST", { message: "This work is not handed in online." });
        const submittedAt = stamp();
        const submission = {
          lineItemId: lineItem.id,
          studentId: viewing.id,
          text: input.text,
          attachments: input.attachments,
          submittedAt,
        };
        const i = submissions.findIndex(
          (x) => x.lineItemId === lineItem.id && x.studentId === viewing.id,
        );
        if (i >= 0) submissions.splice(i, 1);
        submissions.push(submission);
        const result = resultFor(lineItem.id, viewing.id);
        if (result.status !== "graded" && result.status !== "excused")
          result.status = submittedAt > lineItem.dueAt ? "late" : "submitted";
        result.submittedAt = submittedAt;
        return { submission, result: assignment.posted ? result : heldResult(result) };
      }),
      queue: os.assignments.queue.handler(({ context, input }) => {
        const lineItem = lineItemFor(input.assignmentId);
        const section = sectionFor(context, lineItem.sectionId);
        const entries = onRegister(section)
          .map(personById)
          .sort((a, b) => a.familyName.localeCompare(b.familyName))
          .map((student) => ({
            student,
            submission: submissionOf(lineItem.id, student.id),
            result: resultOf(lineItem.id, student.id),
          }));
        return { assignment: assignmentOf(lineItem), section, entries };
      }),
      grade: os.assignments.grade.handler(({ context, input }) => {
        const lineItem = lineItemFor(input.assignmentId);
        const section = sectionFor(context, lineItem.sectionId, "grade");
        if (!section.studentIds.includes(input.studentId)) throw new ORPCError("NOT_FOUND");
        assertNotOwnChild(context, input.studentId);
        const result = resultFor(lineItem.id, input.studentId);
        const { comment, ...change } = gradeChange(result, input, stamp());
        Object.assign(result, change);
        if (comment) result.comment = comment;
        else delete result.comment;
        return result;
      }),
      setPosted: os.assignments.setPosted.handler(({ context, input }) => {
        const lineItem = lineItemFor(input.assignmentId);
        sectionFor(context, lineItem.sectionId, "grade");
        const { lineItem: _li, ...meta } = assignmentOf(lineItem);
        assignmentMeta.set(lineItem.id, { ...meta, posted: input.posted });
        return assignmentOf(lineItem);
      }),
    },
    attendance: {
      forStudent: os.attendance.forStudent.handler(({ context, input }) => {
        assertCanSeeStudent(context, input.studentId);
        const records = db.attendance
          .filter((a) => a.studentId === input.studentId && a.sectionId === null)
          .sort((a, b) => b.date.localeCompare(a.date));
        const summary: Record<AttendanceStatus, number> = {
          present: 0,
          absent: 0,
          tardy: 0,
          excused: 0,
        };
        for (const r of records) summary[r.status]++;
        return { records, summary };
      }),
      sectionToday: os.attendance.sectionToday.handler(({ context, input }) => {
        const section = sectionFor(context, input.sectionId, "register");
        const taken = db.attendance.filter(
          (a) => a.sectionId === section.id && a.date === db.today,
        );
        return {
          date: db.today,
          taken: taken.length > 0,
          codes: ["present", "absent", "tardy", "excused"] as AttendanceStatus[],
          entries: onRegister(section).map((id) => ({
            student: personById(id),
            status: taken.find((a) => a.studentId === id)?.status ?? null,
          })),
        };
      }),
      take: os.attendance.take.handler(({ context, input }) => {
        const section = sectionFor(context, input.sectionId, "register");
        const register = onRegister(section);
        // The day the teacher took it (the screen sends it), within the window (as the server).
        const day = input.date;
        if (day > db.today || day < addDays(db.today, -TAKE_WINDOW_DAYS))
          throw new ORPCError("BAD_REQUEST", { message: TAKE_WINDOW_MESSAGE });
        for (const entry of input.entries) {
          if (!register.includes(entry.studentId)) throw new ORPCError("FORBIDDEN");
          assertNotOwnChild(context, entry.studentId);
        }
        for (const entry of input.entries) {
          const id = `att-${entry.studentId}-${section.id}-${day}`;
          db.attendance = db.attendance.filter((a) => a.id !== id);
          db.attendance.push({
            id,
            schoolId: db.school.id,
            studentId: entry.studentId,
            date: day,
            sectionId: section.id,
            status: entry.status,
          });
        }
        return { saved: input.entries.length };
      }),
      absencesToday: os.attendance.absencesToday.handler(({ context }) => {
        if (!isOffice(viewer(context))) throw new ORPCError("FORBIDDEN");
        return db.attendance
          .filter((a) => a.date === db.today && a.sectionId === null && a.status === "absent")
          .map((record) => ({
            record,
            student: personById(record.studentId),
            guardians: db.families
              .filter((f) => f.studentIds.includes(record.studentId))
              .flatMap((f) => f.guardianIds.map(personById)),
          }))
          .sort((a, b) => Number(Boolean(a.record.reason)) - Number(Boolean(b.record.reason)));
      }),
      correct: os.attendance.correct.handler(({ context, input }) => {
        if (!isOffice(viewer(context))) throw new ORPCError("FORBIDDEN");
        if (input.date > db.today) throw new ORPCError("BAD_REQUEST");
        assertNotOwnChild(context, input.studentId);
        const record = {
          id: `att-${input.studentId}-${input.sectionId ?? "day"}-${input.date}`,
          schoolId: db.school.id,
          studentId: input.studentId,
          date: input.date,
          sectionId: input.sectionId,
          status: input.status,
          reason: input.reason,
        };
        db.attendance = [...db.attendance.filter((a) => a.id !== record.id), record];
        return record;
      }),
      register: os.attendance.register.handler(({ context, input }) => {
        if (!isOffice(viewer(context))) throw new ORPCError("FORBIDDEN");
        return db.attendance
          .filter((a) => a.sectionId === null && a.date >= input.from && a.date <= input.to)
          .map((record) => ({ record, student: personById(record.studentId) }))
          .sort(
            (a, b) =>
              a.record.date.localeCompare(b.record.date) ||
              a.student.familyName.localeCompare(b.student.familyName),
          );
      }),
    },
    announcements: {
      list: os.announcements.list.handler(({ context, input }) => {
        const { students, sectionIds, everything } = reach(context, input.studentId);
        return db.announcements
          .filter((a) => everything || audienceIncludes(a.audience, students, sectionIds))
          .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
          .map(announcementCard);
      }),
      reach: os.announcements.reach.handler(({ context, input }) => {
        postableAudience(context, input.audience);
        const inAudience = (s: NewPerson) =>
          input.audience.scope === "school" ||
          (input.audience.scope === "grade"
            ? s.gradeLevel === input.audience.gradeLevel
            : db.sections.some(
                (x) => x.id === sectionIdOf(input.audience) && x.studentIds.includes(s.id),
              ));
        const families = db.families.filter((f) =>
          f.studentIds.some((id) => inAudience(personById(id))),
        );
        return { families: families.length };
      }),
      create: os.announcements.create.handler(({ context, input }) => {
        const author = postableAudience(context, input.audience);
        if (input.urgent && !canMarkUrgent(author)) throw new ORPCError("FORBIDDEN");
        const announcement: Announcement = {
          id: `announcement-${db.announcements.length + 1}-${Date.now().toString(36)}`,
          schoolId: db.school.id,
          authorId: author.id,
          audience: input.audience,
          title: input.title,
          body: input.body,
          publishedAt: stamp(),
          urgent: input.urgent,
        };
        db.announcements.push(announcement);
        return announcementCard(announcement);
      }),
      update: os.announcements.update.handler(({ context, input }) => {
        const { actor, announcement } = changeableAnnouncement(context, input.id);
        if (input.urgent && !announcement.urgent && !canMarkUrgent(actor))
          throw new ORPCError("FORBIDDEN");
        Object.assign(announcement, {
          title: input.title,
          body: input.body,
          urgent: input.urgent,
          editedAt: stamp(),
        });
        return announcementCard(announcement);
      }),
      delete: os.announcements.delete.handler(({ context, input }) => {
        const { announcement } = changeableAnnouncement(context, input.id);
        db.announcements = db.announcements.filter((a) => a !== announcement);
        return { ok: true };
      }),
    },
    discussions: {
      list: os.discussions.list.handler(({ context, input }) => {
        const section = discussionSection(context, input.sectionId);
        return db.discussions
          .filter((d) => d.sectionId === section.id)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map((d) => ({
            ...d,
            replyCount: db.discussionReplies.filter((r) => r.discussionId === d.id).length,
          }));
      }),
      get: os.discussions.get.handler(({ context, input }) => {
        const discussion = openDiscussion(context, input.id);
        const replies = db.discussionReplies
          .filter((r) => r.discussionId === discussion.id)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        const ids = new Set([discussion.authorId, ...replies.map((r) => r.authorId)]);
        const people = [...ids]
          .map(personById)
          .map(({ id, givenName, familyName, arabicName, roles }) => ({
            id,
            givenName,
            familyName,
            arabicName,
            roles,
          }));
        return { discussion, replies, people };
      }),
      create: os.discussions.create.handler(({ context, input }) => {
        const viewing = viewer(context);
        const section = db.sections.find((s) => s.id === input.sectionId);
        if (!section) throw new ORPCError("NOT_FOUND");
        if (!teachesSection(section, viewing.id) && !isPrincipal(viewing))
          throw new ORPCError("FORBIDDEN");
        const discussion = {
          id: `disc-${db.discussions.length + 1}-${Date.now().toString(36)}`,
          schoolId: section.schoolId,
          sectionId: section.id,
          authorId: viewing.id,
          title: input.title,
          prompt: input.prompt,
          minWords: input.minWords,
          createdAt: stamp(),
        };
        db.discussions.push(discussion);
        return discussion;
      }),
      reply: os.discussions.reply.handler(({ context, input }) => {
        const viewing = viewer(context);
        const discussion = openDiscussion(context, input.id);
        if (hasRole(viewing, "student") && wordCount(input.body) < discussion.minWords)
          throw new ORPCError("BAD_REQUEST", {
            message: `A reply needs at least ${discussion.minWords} words.`,
          });
        if (wordCount(input.body) === 0 && input.attachments.length === 0)
          throw new ORPCError("BAD_REQUEST", { message: "The reply is empty." });
        const reply = {
          id: `disc-reply-${db.discussionReplies.length + 1}-${Date.now().toString(36)}`,
          schoolId: discussion.schoolId,
          discussionId: discussion.id,
          authorId: viewing.id,
          body: input.body,
          attachments: input.attachments,
          createdAt: stamp(),
        };
        db.discussionReplies.push(reply);
        return reply;
      }),
    },
    projects: {
      list: os.projects.list.handler(({ context }) => {
        staffOnly(context);
        return {
          projects: [...db.projects].sort(
            (a, b) => a.stage.localeCompare(b.stage) || a.position - b.position,
          ),
          staff: db.people.filter(isStaff),
          log: db.auditLog.filter((e) => e.action.startsWith("project.")).reverse(),
        };
      }),
      delete: os.projects.delete.handler(({ context, input }) => {
        const actor = staffOnly(context);
        const project = db.projects.find((p) => p.id === input.id);
        if (!project) throw new ORPCError("NOT_FOUND");
        if (project.ownerId !== actor.id && !isPrincipal(actor))
          throw new ORPCError("FORBIDDEN", {
            message: "Only the owner or the principal can delete a project.",
          });
        db.projects = applyMove(db.projects, project.id, project.stage, Infinity).filter(
          (p) => p.id !== project.id,
        );
        db.auditLog.push({
          id: `audit-${db.auditLog.length + 1}`,
          schoolId: db.school.id,
          at: stamp(),
          actorId: actor.id,
          subjectId: project.id,
          action: "project.deleted",
          title: project.title,
        });
        return { ok: true };
      }),
      create: os.projects.create.handler(({ context, input }) => {
        staffOnly(context);
        const owner = staffMember(input.ownerId);
        const stage = input.nextStep ? ("doing" as const) : ("idea" as const);
        const project: Project = {
          id: `project-${db.projects.length + 1}-${Date.now().toString(36)}`,
          schoolId: db.school.id,
          title: input.title,
          description: input.description || undefined,
          stage,
          nextStep: input.nextStep || undefined,
          ownerId: owner.id,
          helperIds: [],
          dueOn: input.dueOn || undefined,
          links: [],
          comments: [],
          changedAt: stamp(),
          labels: input.labels ?? [],
          position: db.projects.filter((p) => p.stage === stage).length,
        };
        db.projects.push(project);
        return project;
      }),
      update: os.projects.update.handler(({ context, input }) => {
        const project = editableProject(context, input.id);
        const { id: _, dueOn, ownerId, ...fields } = input;
        Object.assign(project, fields, {
          ...(ownerId && { ownerId: staffMember(ownerId).id }),
          ...(dueOn !== undefined && { dueOn: dueOn || undefined }),
          ...(fields.description !== undefined && { description: fields.description || undefined }),
          changedAt: stamp(),
        });
        return project;
      }),
      move: os.projects.move.handler(({ context, input }) => {
        const project = editableProject(context, input.id);
        const nextStep = input.nextStep || project.nextStep;
        const waitingOn = input.waitingOn || project.waitingOn;
        if (input.stage === "doing" && !nextStep)
          throw new ORPCError("BAD_REQUEST", { message: "Add the next step." });
        if (input.stage === "waiting" && !waitingOn)
          throw new ORPCError("BAD_REQUEST", { message: "Say who or what you're waiting on." });
        if (project.stage !== input.stage)
          db.auditLog.push({
            id: `audit-${db.auditLog.length + 1}`,
            schoolId: db.school.id,
            at: stamp(),
            actorId: viewer(context).id,
            subjectId: project.id,
            action: "project.moved",
            title: project.title,
            from: project.stage,
            to: input.stage,
          });
        db.projects = applyMove(db.projects, project.id, input.stage, input.position ?? Infinity);
        const moved = db.projects.find((p) => p.id === project.id)!;
        Object.assign(moved, {
          nextStep,
          waitingOn: input.stage === "waiting" ? waitingOn : undefined,
          changedAt: stamp(),
        });
        return moved;
      }),
      comment: os.projects.comment.handler(({ context, input }) => {
        const actor = staffOnly(context);
        const project = db.projects.find((p) => p.id === input.id);
        if (!project) throw new ORPCError("NOT_FOUND");
        // Any staff member can comment; editing stays with the owner and helpers.
        project.comments.push({ authorId: actor.id, at: stamp(), body: input.body });
        project.changedAt = stamp();
        return project;
      }),
    },
    webhooks: {
      list: os.webhooks.list.handler(({ context }) => {
        admin.principalOnly(viewer(context));
        return { endpoints: db.webhookEndpoints, deliveries: [...db.webhookDeliveries].reverse() };
      }),
      create: os.webhooks.create.handler(({ context, input }) => {
        admin.principalOnly(viewer(context));
        if (isPrivateEndpoint(input.url) && !input.allowPrivate)
          throw new ORPCError("BAD_REQUEST", {
            message: "That address is on the school's own network.",
          });
        const key = crypto.getRandomValues(new Uint8Array(24));
        const secret = `whsec_${btoa(String.fromCharCode(...key))}`;
        const endpoint = {
          id: `endpoint-${db.webhookEndpoints.length + 1}-${Date.now().toString(36)}`,
          schoolId: db.school.id,
          url: input.url,
          events: input.events,
          paused: false,
          allowPrivate: input.allowPrivate,
          secretEnd: secret.slice(-4),
          createdAt: admin.stamp(),
        };
        admin.secrets.set(endpoint.id, secret);
        db.webhookEndpoints.push(endpoint);
        return { endpoint, secret };
      }),
      setPaused: os.webhooks.setPaused.handler(({ context, input }) => {
        admin.principalOnly(viewer(context));
        const endpoint = admin.endpoint(input.id);
        endpoint.paused = input.paused;
        return endpoint;
      }),
      delete: os.webhooks.delete.handler(({ context, input }) => {
        admin.principalOnly(viewer(context));
        db.webhookEndpoints.splice(db.webhookEndpoints.indexOf(admin.endpoint(input.id)), 1);
        admin.secrets.delete(input.id);
        return { ok: true };
      }),
      test: os.webhooks.test.handler(({ context, input }) => {
        admin.principalOnly(viewer(context));
        const endpoint = admin.endpoint(input.id);
        return admin.deliver(endpoint, endpoint.events[0]!, { test: "true" }, true);
      }),
      resend: os.webhooks.resend.handler(({ context, input }) => {
        admin.principalOnly(viewer(context));
        const old = db.webhookDeliveries.find((d) => d.id === input.deliveryId);
        if (!old) throw new ORPCError("NOT_FOUND");
        const { data: ids } = WebhookEvent.parse(JSON.parse(old.body));
        return admin.deliver(admin.endpoint(old.endpointId), old.event, ids, old.test);
      }),
    },
    alerts: {
      audience: os.alerts.audience.handler(({ context }) => {
        admin.principalOnly(viewer(context));
        const reached = admin.alertReach();
        return {
          families: reached.length,
          phones: reached.reduce((n, f) => n + f.phones.length, 0),
          noMobile: reached.filter((f) => !f.phones.length).length,
          optedOut: reached.reduce(
            (n, f) => n + f.phones.filter((p) => p.outcome === "optedOut").length,
            0,
          ),
        };
      }),
      send: os.alerts.send.handler(async ({ context, input }) => {
        const sender = admin.principalOnly(viewer(context));
        const sentAt = admin.stamp();
        const families = input.test
          ? [{ id: sender.id, name: sender.familyName, phones: [{ outcome: "delivered" }] }]
          : admin.alertReach();
        const phones = families.flatMap((f) => f.phones);
        const count = (o: string) => phones.filter((p) => p.outcome === o).length;
        const alert = {
          id: `alert-${db.alerts.length + 1}`,
          schoolId: db.school.id,
          senderId: sender.id,
          template: input.template,
          message: input.message,
          sentAt,
          test: input.test,
          segments: smsSegments(input.message).segments,
          report: {
            sent: phones.length - count("optedOut"),
            delivered: count("delivered"),
            failed: count("failed"),
            optedOut: count("optedOut"),
            noMobile: families.filter((f) => !f.phones.length).length,
            notReached: families
              .filter((f) => !f.phones.some((p) => p.outcome === "delivered"))
              .map((f) => ({
                familyId: f.id,
                name: f.name,
                reason: !f.phones.length
                  ? ("noMobile" as const)
                  : f.phones.some((p) => p.outcome === "failed")
                    ? ("failed" as const)
                    : ("optedOut" as const),
              })),
          },
        };
        db.alerts.push(alert);
        if (!input.test) {
          await admin.emit("alert.sent", { alertId: alert.id, template: input.template });
          // Families also see it at the top of the app, so a missed text still reaches them.
          db.announcements.push({
            id: `announcement-${alert.id}`,
            schoolId: db.school.id,
            authorId: sender.id,
            audience: { scope: "school" },
            title: input.message.split(/[.!?\n]/)[0]!.slice(0, 80),
            body: input.message,
            publishedAt: sentAt,
            urgent: true,
          });
        }
        return alert;
      }),
      latest: os.alerts.latest.handler(({ context }) => {
        admin.principalOnly(viewer(context));
        return db.alerts.filter((a) => !a.test).at(-1) ?? null;
      }),
    },
    exports: {
      oneRoster: os.exports.oneRoster.handler(({ context, input }) => {
        admin.principalOnly(viewer(context));
        // The real module also writes this to the disclosure log (ADR 0007) and pushes by SFTP (#35).
        return buildOneRoster(db, input);
      }),
    },
    feedback: {
      send: os.feedback.send.handler(({ context, input }) => {
        const person = viewer(context);
        const id = `feedback-${db.feedback.length + 1}`;
        db.feedback.push({
          id,
          schoolId: db.school.id,
          at: admin.stamp(),
          personId: person.id,
          personName: `${person.givenName} ${person.familyName}`,
          ...input,
        });
        return { id };
      }),
      list: os.feedback.list.handler(({ context }) => {
        admin.principalOnly(viewer(context));
        return db.feedback.toReversed();
      }),
    },
    imports: {
      preview: os.imports.preview.handler(({ context, input }) => {
        admin.officeOrPrincipal(viewer(context));
        const { rows, problems } = readRows(input.csv);
        return { rows, problems, ...proposeFamilies(rows, db.people) };
      }),
      commit: os.imports.commit.handler(async ({ context, input }) => {
        admin.officeOrPrincipal(viewer(context));
        const plan = importPlanFor(input.csv, db.people, input.decisions);
        if (plan.undecided)
          throw new ORPCError("BAD_REQUEST", {
            message: `${plan.undecided} families still need a decision.`,
          });
        const report = {
          studentsAdded: 0,
          guardiansAdded: 0,
          familiesAdded: 0,
          rowsSkipped: plan.rowsSkipped,
        };
        const batch = Date.now().toString(36);
        let n = 0;
        for (const fam of plan.families) {
          const add = (p: Omit<Person, "id" | "schoolId">) => {
            const id = PersonId.parse(`import-${batch}-${++n}`);
            db.people.push({ id, schoolId: db.school.id, ...p });
            return id;
          };
          const studentIds = fam.students.map((st) =>
            add({ ...st, roles: ["student"], permissions: [] }),
          );
          const guardianIds = fam.guardians.map((g) => {
            const known = g.existingId && db.people.find((p) => p.id === g.existingId);
            if (known) {
              // A teacher who is also a parent gains the parent role, so they see their child.
              if (!known.roles.includes("parent")) known.roles = [...known.roles, "parent"];
              return known.id;
            }
            report.guardiansAdded++;
            return add({
              givenName: g.givenName,
              familyName: g.familyName,
              ...(g.email ? { email: g.email } : {}),
              ...(g.phone ? { phone: g.phone } : {}),
              roles: ["parent"],
              permissions: [],
            });
          });
          report.studentsAdded += studentIds.length;
          db.families.push({
            id: `family-${batch}-${report.familiesAdded}`,
            schoolId: db.school.id,
            name: fam.name,
            guardianIds,
            studentIds,
          });
          for (const guardianId of guardianIds)
            for (const studentId of studentIds)
              db.guardianships.push({
                id: `guardianship-${guardianId}-${studentId}`,
                schoolId: db.school.id,
                guardianId,
                studentId,
                seesGrades: true,
                receivesNotices: true,
                canPickUp: true,
                separateHousehold: false,
              });
          report.familiesAdded++;
          for (const studentId of studentIds) await admin.emit("student.enrolled", { studentId });
        }
        return report;
      }),
    },
    calendar: {
      events: os.calendar.events.handler(({ context, input }) =>
        eventsFor(context, input.from, input.to, input.studentId),
      ),
      sections: os.calendar.sections.handler(({ context }) => {
        const { students, sectionIds } = reach(context);
        const sections = db.sections.filter((s) => sectionIds.has(s.id));
        return sections.map((s) => ({
          id: s.id,
          courseName: s.courseName,
          gradeLevel: s.gradeLevel,
          studentIds: students.filter((st) => s.studentIds.includes(st.id)).map((st) => st.id),
        }));
      }),
      createPersonal: os.calendar.createPersonal.handler(({ context, input }) => {
        const startsAt = `${input.date}T${input.time ?? "00:00"}:00`;
        const event: CalendarEvent = {
          id: `event-personal-${crypto.randomUUID()}`,
          schoolId: db.school.id,
          title: input.title,
          startsAt,
          endsAt: input.time ? startsAt : `${input.date}T23:59:00`,
          allDay: !input.time,
          audience: { scope: "school" },
          kind: "personal",
          ownerId: viewer(context).id,
        };
        db.events.push(event);
        return event;
      }),
      feed: os.calendar.feed.handler(({ context, input }) => {
        const person = viewer(context);
        const from = addDays(db.today, -30);
        const to = addDays(db.today, 365);
        const toFeed = (e: CalendarEvent, title = e.title): FeedEvent => ({
          id: e.id,
          title,
          start: e.startsAt,
          end: e.endsAt,
          allDay: e.allDay,
        });
        const build = (name: string, filename: string, events: FeedEvent[]) => ({
          name,
          filename,
          ics: toICalendar({
            name,
            host: FEED_HOST,
            timeZone: db.school.timeZone,
            stamp: `${db.today}T${new Date().toTimeString().slice(0, 8)}`,
            events,
          }),
        });
        const inRange = (e: CalendarEvent) =>
          e.endsAt.slice(0, 10) >= from && e.startsAt.slice(0, 10) <= to;

        if (input.scope === "public") {
          // shortcut: school-wide events count as public until admins can mark events public (#36).
          const events = db.events.filter(
            (e) =>
              !e.ownerId && e.kind !== "project" && e.audience.scope === "school" && inRange(e),
          );
          return build(
            db.school.name,
            "school-events.ics",
            events.map((e) => toFeed(e)),
          );
        }

        const { students, sectionIds } = reach(context);
        const sections = db.sections.filter((s) => sectionIds.has(s.id));
        if (input.scope === "section") {
          const section = db.sections.find((s) => s.id === input.sectionId);
          if (!section) throw new ORPCError("NOT_FOUND");
          if (!sections.includes(section)) throw new ORPCError("FORBIDDEN");
          const events = db.events.filter(
            (e) =>
              e.audience.scope === "section" && e.audience.sectionId === section.id && inRange(e),
          );
          return build(
            section.courseName,
            `${section.id}.ics`,
            events.map((e) => toFeed(e)),
          );
        }

        // A parent's feed names the child on each class date; no grades, no notes.
        const events = eventsFor(context, from, to).flatMap((e) => {
          const a = e.audience;
          const section =
            a.scope === "section" ? sections.find((s) => s.id === a.sectionId) : undefined;
          if (!hasRole(person, "parent") || !section) return [toFeed(e)];
          return students
            .filter((st) => section.studentIds.includes(st.id))
            .map((st) => ({ ...toFeed(e, `${st.givenName}: ${e.title}`), id: `${e.id}-${st.id}` }));
        });
        return build(
          `${db.school.shortName}: ${person.givenName} ${person.familyName}`,
          "my-school-calendar.ics",
          events,
        );
      }),
      feedLink: os.calendar.feedLink.handler(({ context, input }) =>
        feedLink(context, input?.sectionId),
      ),
      resetFeed: os.calendar.resetFeed.handler(({ context, input }) =>
        feedLink(context, input?.sectionId, true),
      ),
      feedSettings: os.calendar.feedSettings.handler(({ context }) => {
        principalOnly(context);
        return feedSettings;
      }),
      setFeedSettings: os.calendar.setFeedSettings.handler(({ context, input }) => {
        principalOnly(context);
        feedSettings = input;
        return feedSettings;
      }),
    },
    messaging: {
      threads: os.messaging.threads.handler(({ context }) => {
        const me = viewer(context);
        return db.threads
          .filter((t) => t.participantIds.includes(me.id))
          .sort((a, b) => b.messages.at(-1)!.sentAt.localeCompare(a.messages.at(-1)!.sentAt))
          .map((t) => threadView(t, me.id));
      }),
      recipients: os.messaging.recipients.handler(({ context }) => recipients(viewer(context))),
      start: os.messaging.start.handler(({ context, input }) => {
        const me = viewer(context);
        const section = recipients(me).find((r) => r.section.id === input.sectionId);
        const allowed = new Set(section?.students.map((s) => s.student.id));
        if (!section || !input.studentIds.every((id) => allowed.has(id)))
          throw new ORPCError("FORBIDDEN");
        // One conversation per family, so families never see each other. A child with two homes has two.
        const chosen = new Set(input.studentIds);
        return db.families
          .filter((f) => f.guardianIds.length > 0 && f.studentIds.some((id) => chosen.has(id)))
          .map((f) => {
            const thread: Thread = {
              id: `thread-${crypto.randomUUID()}`,
              schoolId: db.school.id,
              subject: input.subject,
              participantIds: [me.id, ...f.guardianIds],
              studentId: f.studentIds.find((id) => chosen.has(id)),
              sectionId: input.sectionId,
              messages: [],
              readAt: {},
              starredBy: [],
              archivedBy: [],
            };
            post(thread, me.id, input.body);
            db.threads.push(thread);
            return threadView(thread, me.id);
          });
      }),
      send: os.messaging.send.handler(({ context, input }) => {
        const me = viewer(context);
        const thread = ownThread(input.threadId, me.id);
        post(thread, me.id, input.body);
        return threadView(thread, me.id);
      }),
      update: os.messaging.update.handler(({ context, input }) => {
        const me = viewer(context);
        const thread = ownThread(input.threadId, me.id);
        if (input.unread !== undefined)
          thread.readAt[me.id] = input.unread ? "" : thread.messages.at(-1)!.sentAt;
        thread.starredBy = toggle(thread.starredBy, me.id, input.starred);
        thread.archivedBy = toggle(thread.archivedBy, me.id, input.archived);
        return threadView(thread, me.id);
      }),
      oversee: os.messaging.oversee.handler(({ context, input }) => {
        const me = viewer(context);
        if (!isOffice(me)) throw new ORPCError("FORBIDDEN");
        const thread = db.threads.find((t) => t.id === input.threadId);
        if (!thread) throw new ORPCError("NOT_FOUND");
        db.auditLog.push({
          id: `audit-${db.auditLog.length + 1}`,
          schoolId: db.school.id,
          at: admin.stamp(),
          actorId: me.id,
          action: "thread.opened",
          subjectId: thread.id,
          reason: input.reason,
        });
        return threadView(thread, me.id);
      }),
    },
  });

  /** Someone else's thread answers NOT_FOUND, the same as a missing one, so IDs reveal nothing. */
  function ownThread(threadId: string, personId: PersonId) {
    const thread = db.threads.find((t) => t.id === threadId);
    if (!thread?.participantIds.includes(personId)) throw new ORPCError("NOT_FOUND");
    return thread;
  }

  function threadView(t: Thread, personId: string): ThreadWithPeople {
    const { starredBy, archivedBy, ...rest } = t;
    return {
      ...rest,
      participants: t.participantIds.flatMap((id) => db.people.find((p) => p.id === id) ?? []),
      sectionName: db.sections.find((s) => s.id === t.sectionId)?.courseName,
      unread: isUnread(t, personId),
      starred: starredBy.includes(personId),
      archived: archivedBy.includes(personId),
    };
  }

  /** A new message brings the thread back to everyone's inbox. */
  function post(thread: Thread, authorId: PersonId, body: string) {
    const sentAt = `${db.today}T${new Date().toTimeString().slice(0, 8)}`;
    thread.messages.push({ id: `${thread.id}-m${thread.messages.length}`, authorId, body, sentAt });
    thread.readAt[authorId] = sentAt;
    thread.archivedBy = [];
  }

  /**
   * Classes a person may write about: a teacher their own, the principal and office every class.
   * Parents and students reply only. Families are reached through their child.
   */
  function recipients(person: SchoolPerson): RecipientClass[] {
    const all = isOffice(person);
    if (!hasRole(person, "teacher") && !all) return [];
    const guardiansOf = (studentId: PersonId) =>
      db.families
        .filter((f) => f.studentIds.includes(studentId))
        .flatMap((f) => f.guardianIds)
        .flatMap((id) => db.people.find((p) => p.id === id) ?? []);
    return db.sections
      .filter((s) => all || s.teacherIds.includes(person.id))
      .map((s) => ({
        section: { id: s.id, courseName: s.courseName },
        students: s.studentIds
          .flatMap((id) => db.people.find((p) => p.id === id) ?? [])
          .map((student) => ({ student, guardians: guardiansOf(student.id) }))
          .filter((r) => r.guardians.length > 0)
          .sort((a, b) => a.student.familyName.localeCompare(b.student.familyName)),
      }));
  }
}

/** Unread when someone else wrote since the person last opened it, or they marked it unread. */
export function isUnread(thread: Pick<Thread, "messages" | "readAt">, personId: string) {
  const last = thread.messages.at(-1);
  if (!last) return false;
  const read = thread.readAt[personId];
  return read === undefined ? last.authorId !== personId : read < last.sentAt;
}

function toggle(ids: string[], id: string, on: boolean | undefined) {
  if (on === undefined) return ids;
  return on ? [...new Set([...ids, id])] : ids.filter((x) => x !== id);
}

/**
 * A client that answers the contract in the browser. `getViewerId` is read on every call,
 * so the View as switch takes effect at once. Default: the demo teacher.
 */
export function createFakeClient(
  options: { getViewerId?: () => string | undefined } = {},
): ApiClient {
  return createRouterClient(createFakeRouter(), {
    context: () => ({ viewerId: options.getViewerId?.() ?? DEMO.teacher }),
  });
}
