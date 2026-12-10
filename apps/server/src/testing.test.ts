import { Client } from "pg";
import { expect, it } from "vitest";
import { describePostgres, ensureControlDatabase } from "./testing.ts";

describePostgres("the PostgreSQL test gate", () => {
  it("lets parallel workers create the same control database", async () => {
    const target = new URL(process.env["CONTROL_DATABASE_URL"]!);
    target.pathname = `/school_os_race_${Date.now().toString(36)}`;
    const server = new URL(target);
    server.pathname = "/postgres";
    try {
      const runs = Array.from({ length: 4 }, () => ensureControlDatabase(target.toString()));
      await expect(Promise.all(runs)).resolves.toHaveLength(4);
    } finally {
      const client = new Client({ connectionString: server.toString() });
      await client.connect();
      await client.query(`drop database if exists ${target.pathname.slice(1)}`);
      await client.end();
    }
  });
});
