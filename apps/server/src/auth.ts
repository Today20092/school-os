// Sign-in with Better Auth (ADR 0010, issue 109): Google for staff on Google Workspace, an email link
// for parents without Google (issue 10), and in development a picker of the fake people, like View as.
// Each school's accounts and sessions live in its own database (ADR 0004), so each school has its
// own Better Auth instance. A sign-in account always maps to one existing person: nobody signs up.
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { magicLink } from "better-auth/plugins/magic-link";
import { PersonId } from "@school-os/contract";
import { eq, sql } from "drizzle-orm";
import * as z from "zod";
import { config } from "./config.ts";
import { devPrint } from "./log.ts";
import { configuredEmail } from "./notifications.ts";
import {
  controlDb,
  controlSchema,
  schoolSchema as t,
  type SchoolConnection,
  type SchoolDb,
} from "./db/index.ts";
import { publicOrigin } from "./origin.ts";

const secret =
  config.BETTER_AUTH_SECRET ??
  (config.dev ? "development-only-secret-not-for-production-use-0123456789" : undefined);

/** Development: email links go here (and to the terminal) instead of being sent. */
export const devOutbox: { email: string; url: string }[] = [];

/** Links being made for a notice email, which carries the link itself instead of a second email. */
const captured = new Map<string, (url: string) => void>();

/**
 * Sends an email link, but only to an address that belongs to a person of this school, so the
 * sign-in form can't be used to send the school's mail to anyone.
 */
async function sendMagicLink(db: SchoolDb, { email, url }: { email: string; url: string }) {
  const capture = captured.get(email);
  if (capture) return capture(url);
  if (!(await personWithEmail(db, email))) return;
  if (configuredEmail)
    return configuredEmail({
      to: email,
      subject: "Your sign-in link",
      text: `Open this link to sign in. It works once, for a few minutes.\n\n${url}\n`,
    });
  if (!config.dev)
    throw new APIError("NOT_IMPLEMENTED", { message: "Email sign-in is not set up." });
  devOutbox.push({ email, url });
  devPrint(`Sign-in link for ${email}: ${url}`);
}

/** Development only: sign in as any person of this school, the server side of View as. */
const devSignIn = ({ db }: SchoolConnection) =>
  ({
    id: "dev-sign-in",
    endpoints: {
      devSignIn: createAuthEndpoint(
        "/dev/sign-in",
        { method: "POST", body: z.object({ personId: PersonId }) },
        async (ctx) => {
          const { personId } = ctx.body;
          const [person] = await db.select().from(t.person).where(eq(t.person.id, personId));
          if (!person) throw new APIError("NOT_FOUND", { message: "No such person." });
          const users = ctx.context.internalAdapter;
          const [existing] = await db
            .select({ id: t.authUser.id })
            .from(t.authUser)
            .where(eq(t.authUser.personId, personId));
          const user = existing
            ? await users.findUserById(existing.id)
            : await users.createUser(
                {
                  name: `${person.givenName} ${person.familyName}`,
                  // The person's own address, so a later email link finds the same account.
                  email: person.email ?? `${personId}@dev.invalid`,
                  emailVerified: true,
                  personId,
                },
                { method: "dev-sign-in" },
              );
          if (!user) throw new APIError("INTERNAL_SERVER_ERROR");
          const session = await users.createSession(user.id);
          await setSessionCookie(ctx, { session, user });
          return ctx.json({ personId });
        },
      ),
    },
  }) satisfies BetterAuthPlugin;

const personWithEmail = async (db: SchoolDb, email: string) =>
  (
    await db
      .select({ id: t.person.id })
      .from(t.person)
      .where(eq(sql`lower(${t.person.email})`, email.toLowerCase()))
  )[0];

function createAuth(school: SchoolConnection) {
  // main.ts refuses to start without it (missingForProduction); this guards any other entry point.
  if (!secret) throw new Error("Set BETTER_AUTH_SECRET.");
  const { db } = school;
  const { GOOGLE_CLIENT_ID: googleId, GOOGLE_CLIENT_SECRET: googleSecret } = config;
  // Links and cookies use the school's https address in production (origin.ts).
  const baseURL = !config.dev && school.hostname ? publicOrigin(school.hostname) : undefined;
  return betterAuth({
    basePath: "/auth",
    baseURL,
    secret,
    trustedOrigins:
      config.TRUSTED_ORIGINS?.split(",") ?? (baseURL ? [baseURL] : ["http://localhost:5173"]),
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: t.authUser,
        session: t.authSession,
        account: t.authAccount,
        verification: t.authVerification,
      },
    }),
    user: { additionalFields: { personId: { type: "string", required: true, input: false } } },
    socialProviders:
      googleId && googleSecret
        ? { google: { clientId: googleId, clientSecret: googleSecret } }
        : {},
    databaseHooks: {
      user: {
        create: {
          // Google or an email link: the address must belong to a person here, or sign-in fails.
          before: async (user) => {
            if (typeof user["personId"] === "string") return { data: user };
            const person = await personWithEmail(db, user.email);
            return person ? { data: { ...user, personId: person.id } } : false;
          },
        },
      },
    },
    plugins: [
      magicLink({ sendMagicLink: (link) => sendMagicLink(db, link) }),
      ...(config.dev ? [devSignIn(school)] : []),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
const bySchool = new Map<string, Auth>();

/** The sign-in service for one school. */
export function authFor(school: SchoolConnection): Auth {
  let auth = bySchool.get(school.schoolId);
  if (!auth) {
    auth = createAuth(school);
    bySchool.set(school.schoolId, auth);
  }
  return auth;
}

/** The person signed in on this request, or undefined. */
export async function signedInPerson(school: SchoolConnection, headers: Headers) {
  const session = await authFor(school).api.getSession({ headers });
  if (!session) return undefined;
  // `school-os revoke-sessions` invalidates every session created before it ran.
  const [row] = await controlDb
    .select({ revokedAt: controlSchema.school.sessionsRevokedAt })
    .from(controlSchema.school)
    .where(eq(controlSchema.school.id, school.schoolId));
  if (row?.revokedAt && new Date(session.session.createdAt) <= new Date(row.revokedAt))
    return undefined;
  return PersonId.parse(session.user.personId);
}

/** A one-time sign-in link on `origin` (the school's address) for a notice email to carry. */
export async function signInLinkFor(
  school: SchoolConnection,
  email: string,
  origin: string,
  callbackURL = "/",
) {
  let url = "";
  // shortcut: two links made for one address at the same moment would cross; fine for one worker.
  captured.set(email, (u) => (url = u));
  try {
    // Through the handler, so the link is built from this origin as for a request from the app.
    const res = await authFor(school).handler(
      new Request(`${origin}/auth/sign-in/magic-link`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, callbackURL }),
      }),
    );
    if (!res.ok) throw new Error(`Sign-in link failed: ${res.status} ${await res.text()}`);
  } finally {
    captured.delete(email);
  }
  return url;
}
