// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does).
import { afterAll, expect, it } from "vitest";
import { describePostgres } from "./testing.ts";

describePostgres("background jobs on PostgreSQL", () => {
  let stop: (() => Promise<void>) | undefined;
  afterAll(() => stop?.());

  it("runs a typed job and retries it after a failure", async () => {
    const { startJobs } = await import("./jobs.ts");
    const { ensureDatabase } = await import("./db/migrate.ts");
    await ensureDatabase(process.env["CONTROL_DATABASE_URL"]!);

    const seen: string[] = [];
    let attempts = 0;
    const done = new Promise<void>((resolve) => {
      void startJobs(process.env["CONTROL_DATABASE_URL"]!, {
        "test.echo": async ({ text }: { text: string }) => {
          attempts++;
          if (attempts === 1) throw new Error("first try fails");
          seen.push(text);
          resolve();
        },
      }).then((jobs) => {
        stop = () => jobs.stop();
        return jobs.send("test.echo", { text: "hello" });
      });
    });

    await done;
    expect(seen).toEqual(["hello"]);
    expect(attempts).toBe(2);
  }, 30_000);

  it("backs off notice delivery for hours, not seconds", async () => {
    const { startJobs } = await import("./jobs.ts");
    const { PgBoss } = await import("pg-boss");
    const url = process.env["CONTROL_DATABASE_URL"]!;
    const jobs = await startJobs(url, { "notice.deliver": async () => {} });
    const boss = new PgBoss(url);
    await boss.start();
    try {
      expect(await boss.getQueue("notice.deliver")).toMatchObject({
        retryLimit: 10,
        retryDelay: 30,
        retryBackoff: true,
      });
    } finally {
      await boss.stop();
      await jobs.stop();
    }
  });

  it("clears a burst of 5,000 jobs within 30 seconds", async () => {
    const { startJobs } = await import("./jobs.ts");
    const total = 5000;
    const seen = new Set<number>();
    let finish!: () => void;
    const done = new Promise<void>((resolve) => (finish = resolve));
    const jobs = await startJobs(process.env["CONTROL_DATABASE_URL"]!, {
      "test.burst": async ({ n }: { n: number }) => {
        seen.add(n);
        if (seen.size === total) finish();
      },
    });
    try {
      const started = Date.now();
      await jobs.sendMany(
        "test.burst",
        Array.from({ length: total }, (_, n) => ({ n })),
      );
      await done;
      console.log(`5,000 jobs cleared in ${Date.now() - started} ms`);
      expect([...seen].sort((a, b) => a - b)).toEqual(Array.from({ length: total }, (_, n) => n));
    } finally {
      await jobs.stop();
    }
  }, 30_000);
});
