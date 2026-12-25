import { PGlite } from "@electric-sql/pglite";
import { expect, it, vi } from "vitest";
import { openDatabase, Pool } from "./pg.ts";

it("times out waiting for a held connection without running the expired query or blocking the next one", async () => {
  const db = await PGlite.create();
  openDatabase(db);
  const pool = new Pool({ connectionString: "postgres://localhost/demo" });
  await pool.query("create table writes (value integer)");
  const held = await pool.connect();
  vi.useFakeTimers();
  let expired = false;
  let laterFinished = false;
  const wait = pool.query("insert into writes values (1)").then(
    () => null,
    (error: unknown) => {
      expired = true;
      return error;
    },
  );
  try {
    await vi.advanceTimersByTimeAsync(29_000);
    const later = pool.query("select value from writes").then((result) => {
      laterFinished = true;
      return result.rows;
    });
    expect(expired).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(expired).toBe(true);
    expect(await wait).toEqual(new Error("Timed out waiting for the demo database connection."));
    expect(laterFinished).toBe(false);
    held.release();
    await expect(later).resolves.toEqual([]);
    await expect(pool.query("select 42 as answer")).resolves.toMatchObject({
      rows: [{ answer: 42 }],
    });
  } finally {
    held.release();
    vi.useRealTimers();
    await wait;
    await db.close();
  }
});
