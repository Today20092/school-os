ALTER TABLE "lunch_week" ALTER COLUMN "deadline" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "lunch_settings" ADD COLUMN "way" text DEFAULT 'orderAhead' NOT NULL;--> statement-breakpoint
ALTER TABLE "lunch_settings" ADD COLUMN "closing" jsonb DEFAULT '{"kind":"week","weekday":5,"time":"12:00"}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "lunch_week" ADD COLUMN "day_closing" jsonb;--> statement-breakpoint
ALTER TABLE "lunch_week" ADD CONSTRAINT "lunch_week_closes" CHECK (num_nonnulls("lunch_week"."deadline", "lunch_week"."day_closing") = 1);