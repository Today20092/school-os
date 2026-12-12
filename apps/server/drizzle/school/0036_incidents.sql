CREATE TABLE "incident" (
	"id" text PRIMARY KEY NOT NULL,
	"school_id" text NOT NULL,
	"ref" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text NOT NULL,
	"procedure" text,
	"route" text NOT NULL,
	"error_name" text NOT NULL,
	"error_code" text,
	"frames" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"app_version" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "incident" ADD CONSTRAINT "incident_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "incident_at_index" ON "incident" USING btree ("at");--> statement-breakpoint
CREATE INDEX "incident_ref_index" ON "incident" USING btree ("ref");