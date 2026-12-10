// Background jobs on pg-boss (ADR 0010), stored in the control database. Each job name has one
// typed handler; a handler that throws is retried, then the job is marked failed.
import { PgBoss } from "pg-boss";
import { log } from "./log.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- each handler declares its own data type
export type JobHandlers = Record<string, (data: any) => Promise<void>>;

export type Jobs<H extends JobHandlers> = {
  send<N extends keyof H & string>(name: N, data: Parameters<H[N]>[0]): Promise<string | null>;
  sendMany<N extends keyof H & string>(name: N, data: Parameters<H[N]>[0][]): Promise<void>;
  stop(): Promise<void>;
};

export const RETRY = { retryLimit: 3, retryDelay: 1 };

/** Jobs that wait on an outside service: an SMTP outage of minutes or hours must not lose mail. */
const RETRY_BY_QUEUE: Record<string, typeof RETRY & { retryBackoff?: boolean }> = {
  // Backs off from 30 s; ten tries span roughly four to eight hours.
  "notice.deliver": { retryLimit: 10, retryDelay: 30, retryBackoff: true },
};

// Measured in #87 (local Docker Postgres): a burst of 5,000 jobs drains in about 1.2 s after a
// 0.4 s insert, and the worker adds about 5 MB idle and 13 MB at peak, so it runs in the server.
// Full batches fetch again at once; an empty queue polls every half second.
export const WORKER = { batchSize: 50, burstWhenBatchFull: true, pollingIntervalSeconds: 0.5 };

export async function startJobs<H extends JobHandlers>(
  connectionString: string,
  handlers: H,
): Promise<Jobs<H>> {
  const boss = new PgBoss(connectionString);
  // pg-boss errors have no caller to throw to.
  boss.on("error", (error) => log.error("pg-boss error", { error }));
  await boss.start();
  for (const [name, handler] of Object.entries(handlers)) {
    const retry = RETRY_BY_QUEUE[name] ?? RETRY;
    await boss.createQueue(name, retry);
    // createQueue leaves an existing queue as it was, so apply changed retry settings too.
    await boss.updateQueue(name, retry);
    await boss.work(name, WORKER, async (jobs) => {
      // One failing job must not retry the rest of its batch: fail it alone, and pg-boss
      // completes only the jobs still active.
      for (const job of jobs) {
        try {
          await handler(job.data);
        } catch (error) {
          await boss.fail(name, job.id, { message: String(error) });
        }
      }
    });
  }
  return {
    send: (name, data) => boss.send(name, data),
    sendMany: async (name, data) => {
      await boss.insert(
        name,
        data.map((d) => ({ data: d })),
      );
    },
    stop: () => boss.stop(),
  };
}
