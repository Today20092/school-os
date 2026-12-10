// The server log: one JSON line per call (level, message, fields) for the host to collect.
// Never log personal data (names, email addresses, record contents) or sign-in links: log ids and
// counts instead (docs/privacy.md).
import { config } from "./config.ts";

type Level = "info" | "warn" | "error";

/** One log line. An error in the fields keeps only its name, message and stack. */
export function format(level: Level, message: string, fields: Record<string, unknown> = {}) {
  const reduced = Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [
      key,
      value instanceof Error
        ? { name: value.name, message: value.message, stack: value.stack }
        : value,
    ]),
  );
  return JSON.stringify({ level, message, ...reduced });
}

const write = (level: Level) => (message: string, fields?: Record<string, unknown>) =>
  (level === "error" ? process.stderr : process.stdout).write(
    `${format(level, message, fields)}\n`,
  );

export const log = { info: write("info"), warn: write("warn"), error: write("error") };

/**
 * Development only: plain text for the developer's terminal, such as a sign-in link in place of an
 * email. It may carry fake personal data, so it refuses to run in production.
 */
export function devPrint(text: string) {
  if (!config.dev) throw new Error("devPrint is for development only.");
  process.stdout.write(`${text}\n`);
}
