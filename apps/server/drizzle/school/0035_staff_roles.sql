CREATE TABLE "role_grant" (
	"role_id" text NOT NULL,
	"person_id" text NOT NULL,
	"scope" jsonb NOT NULL,
	CONSTRAINT "role_grant_person_id_role_id_pk" PRIMARY KEY("person_id","role_id")
);
--> statement-breakpoint
CREATE TABLE "staff_role" (
	"id" text PRIMARY KEY NOT NULL,
	"school_id" text NOT NULL,
	"name" text NOT NULL,
	"abilities" text[] DEFAULT '{}' NOT NULL,
	"full" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "role_grant" ADD CONSTRAINT "role_grant_role_id_staff_role_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."staff_role"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_grant" ADD CONSTRAINT "role_grant_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_role" ADD CONSTRAINT "staff_role_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "staff_role_name_unique" ON "staff_role" USING btree (lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "staff_role_one_full" ON "staff_role" USING btree ("full") WHERE "staff_role"."full";--> statement-breakpoint
-- The roles every school starts with (STARTER_ROLES), then everyone's permission sets as school-wide roles.
INSERT INTO "staff_role" ("id", "school_id", "name", "abilities", "full")
SELECT r.id, s.id, r.name, r.abilities, r."full"
FROM "school" s CROSS JOIN (VALUES
	('role-principal', 'Principal', '{}'::text[], true),
	('role-office', 'Office', '{viewStudents,takeAttendance,viewWork,sendAnnouncements,startConversations,readNotices,keepRegister,overseeMessages,grantCover,managePeople}'::text[], false),
	('role-billing', 'Billing', '{readNotices}'::text[], false)
) AS r(id, name, abilities, "full");--> statement-breakpoint
INSERT INTO "role_grant" ("role_id", "person_id", "scope")
SELECT DISTINCT 'role-' || held.name::text, p.id, '{"kind":"school"}'::jsonb
FROM "person" p CROSS JOIN unnest(p.permissions) AS held(name)
WHERE 'admin' = ANY(p.roles);
