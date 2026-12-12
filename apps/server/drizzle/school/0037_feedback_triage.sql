ALTER TABLE "feedback" ADD COLUMN "category" text DEFAULT 'idea' NOT NULL;--> statement-breakpoint
ALTER TABLE "feedback" ADD COLUMN "status" text DEFAULT 'open' NOT NULL;--> statement-breakpoint
ALTER TABLE "feedback" ADD COLUMN "error_ref" text;--> statement-breakpoint
ALTER TABLE "feedback" ADD COLUMN "app_version" text;--> statement-breakpoint
ALTER TABLE "feedback" ADD COLUMN "language" "language";--> statement-breakpoint
ALTER TABLE "feedback" ADD COLUMN "viewport" text;