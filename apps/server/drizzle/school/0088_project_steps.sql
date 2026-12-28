-- school-os:allow-destructive No data is lost: each project's "next step" line becomes its first step, in this same migration, before the column goes. Nobody is on the step yet and it has no day, since the line had neither.
ALTER TABLE "project" ADD COLUMN "steps" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "project" ADD COLUMN "step_undo" jsonb;--> statement-breakpoint
UPDATE "project" SET "steps" = jsonb_build_array(jsonb_build_object('id', gen_random_uuid()::text, 'title', "next_step", 'done', false)) WHERE trim("next_step") <> '';--> statement-breakpoint
ALTER TABLE "project" DROP COLUMN "next_step";
