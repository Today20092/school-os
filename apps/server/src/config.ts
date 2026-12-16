// The server's settings, read from the environment once. Every other server file takes them from
// here; lint bans `process.env` elsewhere. An unset NODE_ENV means production: the development
// conveniences (dev sign-in, the people picker, sign-in links in the terminal) need
// NODE_ENV=development or test, so a forgotten variable fails closed.
import * as z from "zod";

// Compose and .env files often leave a variable empty; empty means unset.
const text = z
  .string()
  .optional()
  .transform((v) => v || undefined);

const Env = z.object({
  NODE_ENV: text,
  PORT: z.coerce.number().int().positive().default(3000),
  CONTROL_DATABASE_URL: text,
  BETTER_AUTH_SECRET: text.pipe(
    z.string().min(32, "BETTER_AUTH_SECRET must be at least 32 characters.").optional(),
  ),
  TRUSTED_ORIGINS: text,
  // The proxies (CIDR, comma-separated) whose X-Forwarded-For is believed; default: Docker's ranges.
  TRUSTED_PROXIES: text,
  GOOGLE_CLIENT_ID: text,
  GOOGLE_CLIENT_SECRET: text,
  // "on" lets teachers import their own Google Classroom class (#22), through Google sign-in's client.
  GOOGLE_CLASSROOM_IMPORT: text.pipe(z.enum(["on", "off"]).optional()),
  // "on" lets a principal point a webhook at the host's own network (issue 527); link-local stays refused.
  WEBHOOKS_ALLOW_PRIVATE: text.pipe(z.enum(["on", "off"]).optional()),
  SMTP_URL: text,
  MAIL_FROM: text,
  HOST_EMAIL: text,
  VAPID_PUBLIC_KEY: text,
  VAPID_PRIVATE_KEY: text,
  VAPID_SUBJECT: text,
  TWILIO_ACCOUNT_SID: text,
  TWILIO_AUTH_TOKEN: text,
  TWILIO_FROM: text,
  S3_BUCKET: text,
  S3_REGION: text,
  S3_ENDPOINT: text,
  // Read by the S3 client itself; here only so a half-set pair is caught at startup.
  AWS_ACCESS_KEY_ID: text,
  AWS_SECRET_ACCESS_KEY: text,
  FILE_STORAGE_DIR: text,
  // The built web app to serve (the Docker image sets it); unset in development, where Vite serves it.
  WEB_ROOT: text,
  SEED_HOSTNAME: text,
  SEED_DATABASE_URL: text,
  // Development only: start the clock at this instant and let it run, such as the fake school's
  // 2026-12-09T15:00:00Z, so its seeded records are as fresh as on the day they describe.
  CLOCK_START: text.pipe(z.iso.datetime({ offset: true }).optional()),
});

export type Config = z.infer<typeof Env> & { dev: boolean };

export function parseConfig(env: Record<string, string | undefined>): Config {
  const parsed = Env.parse(env);
  return { ...parsed, dev: parsed.NODE_ENV === "development" || parsed.NODE_ENV === "test" };
}

const urlWith = (value: string, protocols: string[]) => {
  try {
    return protocols.includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

/** A secret copied from an example, or one character repeated, is as good as none. */
function weakSecret(secret: string) {
  return (
    new Set(secret).size < 10 ||
    /change[-_ ]?me|replace|example|placeholder|your[-_ ]?secret|^(secret|password)/i.test(secret)
  );
}

/**
 * Why production refuses to start with these settings, one sentence each; empty when it can start.
 * Sessions need a strong secret, sign-in links need email, and a half-configured provider would
 * fail only when someone first uses it. Values are never repeated: they may be secrets.
 */
export function productionProblems(c: Config): string[] {
  if (c.dev) return [];
  const problems: string[] = [];
  const need = (name: keyof Config, why: string) => {
    if (!c[name]) problems.push(`Set ${name}: ${why}.`);
  };
  need("CONTROL_DATABASE_URL", "the server finds every school through it");
  need("BETTER_AUTH_SECRET", "sessions are signed with it");
  need("SMTP_URL", "sign-in links go out by email");
  need("MAIL_FROM", "email needs a sender address");
  if (c.BETTER_AUTH_SECRET && weakSecret(c.BETTER_AUTH_SECRET))
    problems.push("BETTER_AUTH_SECRET looks like a placeholder: use `openssl rand -base64 32`.");
  if (c.CONTROL_DATABASE_URL && !urlWith(c.CONTROL_DATABASE_URL, ["postgres:", "postgresql:"]))
    problems.push("CONTROL_DATABASE_URL must be a postgres:// URL.");
  if (c.SMTP_URL && !urlWith(c.SMTP_URL, ["smtp:", "smtps:"]))
    problems.push("SMTP_URL must be an smtp:// or smtps:// URL.");
  if (c.S3_ENDPOINT && !urlWith(c.S3_ENDPOINT, ["http:", "https:"]))
    problems.push("S3_ENDPOINT must be an http:// or https:// URL.");
  // auth.ts splits on commas without trimming, and URL parsing would forgive the spaces.
  const origins = c.TRUSTED_ORIGINS?.split(",") ?? [];
  if (origins.some((o) => o !== o.trim() || !urlWith(o, ["http:", "https:"])))
    problems.push("TRUSTED_ORIGINS must be https:// origins separated by commas, no spaces.");
  const together = (names: (keyof Config)[], extra?: keyof Config) => {
    const set = names.filter((n) => c[n]);
    if (set.length && set.length < names.length)
      problems.push(`Set ${names.join(", ")} together, or none of them.`);
    else if (set.length && extra && !c[extra])
      problems.push(`Set ${extra} with ${names.join(" and ")}.`);
  };
  together(["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]);
  together(["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"], "VAPID_SUBJECT");
  together(["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM"]);
  together(["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"]);
  if (c.GOOGLE_CLASSROOM_IMPORT === "on" && !(c.GOOGLE_CLIENT_ID && c.GOOGLE_CLIENT_SECRET))
    problems.push("Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET with GOOGLE_CLASSROOM_IMPORT.");
  if (c.S3_ENDPOINT && !c.S3_BUCKET) problems.push("Set S3_BUCKET with S3_ENDPOINT.");
  return problems;
}

export const config = parseConfig(process.env);
