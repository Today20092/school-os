import { describe, expect, it } from "vitest";
import { migrationProblems } from "./check-migrations.ts";

const risky: [rule: string, sql: string][] = [
  ["drop-table", 'DROP TABLE "unit" CASCADE;'],
  ["drop-column", 'ALTER TABLE "unit" DROP COLUMN "title";'],
  ["drop-column", "alter table unit add column a int, drop title;"],
  ["truncate", 'TRUNCATE "unit";'],
  ["column-type", 'ALTER TABLE "unit" ALTER COLUMN "title" SET DATA TYPE varchar(20);'],
  ["column-type", 'ALTER TABLE "unit" ALTER COLUMN "title" TYPE numeric(10, 2);'],
  ["not-null-without-default", 'ALTER TABLE "unit" ADD COLUMN "default" text NOT NULL;'],
  ["index-without-concurrently", 'CREATE INDEX "i" ON "unit" USING btree ("title");'],
  ["index-without-concurrently", 'CREATE UNIQUE INDEX "i" ON "public"."unit" ("title");'],
];

describe("check:db migration SQL rules", () => {
  it.each(risky)("%s fails: %s", (rule, sql) => {
    const problems = migrationProblems("0099_x.sql", `SELECT 1;\n${sql}`);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`0099_x.sql:2 [${rule}]`);
    expect(problems[0]).toContain("school-os:allow-destructive <reason>");
  });

  it.each(risky)("%s needs a reason to pass: %s", (_rule, sql) => {
    const allow = "-- school-os:allow-destructive";
    expect(migrationProblems("x.sql", `${allow} table is empty\n${sql}`)).toEqual([]);
    expect(migrationProblems("x.sql", `${allow}  \n${sql}`).join()).toContain("needs a reason");
    expect(migrationProblems("x.sql", `${sql}\n${allow} too late`)).toHaveLength(1);
  });

  it("passes safe statements", () => {
    const sql = `-- DROP TABLE in a comment
CREATE TABLE "trip" ("id" text PRIMARY KEY NOT NULL, "type" text NOT NULL);--> statement-breakpoint
CREATE INDEX "trip_type" ON "public"."trip" USING btree ("type");
CREATE INDEX CONCURRENTLY "unit_title" ON "unit" ("title");
ALTER TABLE "unit" ADD COLUMN "state" text DEFAULT 'TRUNCATE' NOT NULL;
ALTER TABLE "unit" ADD COLUMN "type" text;
ALTER TABLE "unit" ALTER COLUMN "type" DROP NOT NULL;
ALTER TABLE "unit" DROP CONSTRAINT "unit_check";
ALTER TABLE "unit" ADD CONSTRAINT "unit_check" CHECK ("type" IS NOT NULL);
DROP INDEX "old";`;
    expect(migrationProblems("x.sql", sql)).toEqual([]);
  });
});
