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
  GOOGLE_CLIENT_ID: text,
  GOOGLE_CLIENT_SECRET: text,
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
  FILE_STORAGE_DIR: text,
  // The built web app to serve (the Docker image sets it); unset in development, where Vite serves it.
  WEB_ROOT: text,
  SEED_HOSTNAME: text,
  SEED_DATABASE_URL: text,
});

export type Config = z.infer<typeof Env> & { dev: boolean };

export function parseConfig(env: Record<string, string | undefined>): Config {
  const parsed = Env.parse(env);
  return { ...parsed, dev: parsed.NODE_ENV === "development" || parsed.NODE_ENV === "test" };
}

/** The settings production refuses to start without: sessions need a secret, links need email. */
export function missingForProduction(c: Config): string[] {
  if (c.dev) return [];
  return [
    ...(c.BETTER_AUTH_SECRET ? [] : ["BETTER_AUTH_SECRET"]),
    ...(c.SMTP_URL ? [] : ["SMTP_URL"]),
  ];
}

export const config = parseConfig(process.env);
