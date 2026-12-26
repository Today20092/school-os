ALTER TABLE "notice" ADD COLUMN "at_once" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "quiet_hours" jsonb;--> statement-breakpoint
ALTER TABLE "school" ADD COLUMN "quiet_hours" jsonb DEFAULT '{"kind":"off"}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "school" ADD COLUMN "school_hours" jsonb;--> statement-breakpoint
-- Quiet hours move from Staff Hub to the person (issue 759): keep those already saved there.
UPDATE "person" SET "quiet_hours" = jsonb_build_object('kind', 'daily', 'from', p."preferences"->>'quietFrom', 'to', p."preferences"->>'quietTo')
FROM "hub_profile" p
WHERE p."person_id" = "person"."id" AND p."preferences"->>'quietFrom' <> p."preferences"->>'quietTo';
