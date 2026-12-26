// Background jobs on pg-boss (ADR 0010), stored in the control database. Each job name has one
// typed handler; a handler that throws is retried, then the job is marked failed and copied to the
// queue's dead-letter queue (`<name>.dead`), which `school-os doctor` counts.
import { PgBoss } from "pg-boss";
import { errorKind, log } from "./log.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- each handler declares its own data type
export type JobHandlers = Record<string, (data: any) => Promise<void>>;

export type Jobs<H extends JobHandlers> = {
  send<N extends keyof H & string>(name: N, data: Parameters<H[N]>[0]): Promise<string | null>;
  /** One insert for many jobs, each run after `startAfter` seconds. One whose `id` is already queued or done is skipped. */
  sendMany<N extends keyof H & string>(
    name: N,
    jobs: { id?: string; data: Parameters<H[N]>[0]; startAfter?: number }[],
  ): Promise<void>;
  stop(): Promise<void>;
};

const RETRY = { retryLimit: 3, retryDelay: 1 };

type QueueSettings = typeof RETRY & {
  retryBackoff?: boolean;
  expireInSeconds?: number;
  batchSize?: number;
};

/**
 * Jobs that wait on an outside service: an SMTP outage of minutes or hours must not lose mail.
 * Backs off from 30 s; ten tries span roughly four to eight hours. A job's outside calls each give
 * up after 15-30 s (OUTSIDE_CALL_TIMEOUT_MS), so one job takes at most about 80 s and a batch of 10
 * about 13 minutes, inside the 15-minute expiry: a slow batch is never dispatched twice.
 */
const OUTSIDE_SERVICE: QueueSettings = {
  retryLimit: 10,
  retryDelay: 30,
  retryBackoff: true,
  expireInSeconds: 15 * 60,
  batchSize: 10,
};
const SETTINGS_BY_QUEUE: Record<string, QueueSettings> = {
  "notice.deliver": OUTSIDE_SERVICE,
  "feedback.notify": OUTSIDE_SERVICE,
};

// Measured in #87 (local Docker Postgres): a burst of 5,000 jobs drains in about 1.2 s after a
// 0.4 s insert, and the worker adds about 5 MB idle and 13 MB at peak, so it runs in the server.
// Full batches fetch again at once; an empty queue polls every half second.
const WORKER = { batchSize: 50, burstWhenBatchFull: true, pollingIntervalSeconds: 0.5 };

const deadLetterQueue = (name: string) => `${name}.dead`;

export async function startJobs<H extends JobHandlers>(
  connectionString: string,
  handlers: H,
): Promise<Jobs<H>> {
  const boss = new PgBoss(connectionString);
  // pg-boss errors have no caller to throw to.
  boss.on("error", (error) => log.error("pg-boss error", { error: errorKind(error) }));
  await boss.start();
  /* oxlint-disable no-await-in-loop -- boot starts the queues one at a time, and a batch runs one job at a time so one failure fails only its own job */
  for (const [name, handler] of Object.entries(handlers)) {
    const queueSettings: QueueSettings = SETTINGS_BY_QUEUE[name] ?? RETRY;
    const { batchSize = WORKER.batchSize, ...settings } = queueSettings;
    const deadLetter = deadLetterQueue(name);
    await boss.createQueue(deadLetter);
    const queue = { ...settings, deadLetter };
    await boss.createQueue(name, queue);
    // createQueue leaves an existing queue as it was, so apply changed settings too.
    await boss.updateQueue(name, queue);
    await boss.work(name, { ...WORKER, batchSize }, async (jobs) => {
      // One failing job must not retry the rest of its batch: fail it alone, and pg-boss
      // completes only the jobs still active.
      for (const job of jobs) {
        try {
          await handler(job.data);
        } catch (error) {
          const kind = errorKind(error);
          log.error("job failed", { queue: name, jobId: job.id, error: kind });
          await boss.fail(name, job.id, kind);
        }
      }
    });
  }
  /* oxlint-enable no-await-in-loop */
  return {
    send: (name, data) => boss.send(name, data),
    sendMany: async (name, jobs) => {
      if (jobs.length) await boss.insert(name, jobs);
    },
    // Running jobs get 20 seconds to finish, inside main.ts's 25-second shutdown deadline.
    stop: () => boss.stop({ graceful: true, timeout: 20_000 }),
  };
}

/** Queued, running, failed and dead-letter counts for each queue, for `school-os doctor`. */
export async function jobCounts(connectionString: string) {
  // Reads only: no maintenance, no schedules, no schema changes.
  const boss = new PgBoss({
    connectionString,
    supervise: false,
    schedule: false,
    migrate: false,
    createSchema: false,
  });
  boss.on("error", (error) => log.error("pg-boss error", { error: errorKind(error) }));
  await boss.start();
  try {
    const queues = await boss.getQueues();
    const byName = new Map(queues.map((q) => [q.name, q]));
    return queues
      .filter((q) => !q.name.endsWith(".dead"))
      .map((q) => ({
        queue: q.name,
        queued: q.queuedCount,
        active: q.activeCount,
        failed: q.failedCount,
        deadLetters: byName.get(deadLetterQueue(q.name))?.queuedCount ?? 0,
      }));
  } finally {
    await boss.stop({ graceful: false });
  }
}
