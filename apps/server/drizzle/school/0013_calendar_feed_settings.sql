ALTER TABLE "calendar_feed" DROP CONSTRAINT "calendar_feed_pkey";--> statement-breakpoint
ALTER TABLE "calendar_feed" ADD COLUMN "section_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_feed" ADD CONSTRAINT "calendar_feed_person_id_section_id_pk" PRIMARY KEY("person_id","section_id");--> statement-breakpoint
ALTER TABLE "school" ADD COLUMN "feed_settings" jsonb DEFAULT '{"enabled":true,"offForRoles":[],"publicFeed":false}'::jsonb NOT NULL;
