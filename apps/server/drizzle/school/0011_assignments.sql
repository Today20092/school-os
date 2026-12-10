CREATE TABLE "category" (
	"id" text PRIMARY KEY NOT NULL,
	"school_id" text NOT NULL,
	"section_id" text NOT NULL,
	"name" text NOT NULL,
	"weight" double precision NOT NULL
);
--> statement-breakpoint
CREATE TABLE "line_item" (
	"id" text PRIMARY KEY NOT NULL,
	"school_id" text NOT NULL,
	"section_id" text NOT NULL,
	"category_id" text NOT NULL,
	"grading_period_id" text NOT NULL,
	"title" text NOT NULL,
	"kind" text NOT NULL,
	"description" text,
	"assigned_at" text NOT NULL,
	"due_at" text NOT NULL,
	"points_possible" double precision NOT NULL,
	"source" text NOT NULL,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"submission" text DEFAULT 'online' NOT NULL,
	"posted" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "result" (
	"id" text PRIMARY KEY NOT NULL,
	"school_id" text NOT NULL,
	"line_item_id" text NOT NULL,
	"student_id" text NOT NULL,
	"status" text NOT NULL,
	"score" double precision,
	"submitted_at" text,
	"graded_at" text,
	"comment" text,
	CONSTRAINT "result_line_item_id_student_id_unique" UNIQUE("line_item_id","student_id")
);
--> statement-breakpoint
CREATE TABLE "submission" (
	"school_id" text NOT NULL,
	"line_item_id" text NOT NULL,
	"student_id" text NOT NULL,
	"text" text NOT NULL,
	"attachments" jsonb NOT NULL,
	"submitted_at" text NOT NULL,
	CONSTRAINT "submission_line_item_id_student_id_pk" PRIMARY KEY("line_item_id","student_id")
);
--> statement-breakpoint
ALTER TABLE "category" ADD CONSTRAINT "category_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category" ADD CONSTRAINT "category_section_id_section_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."section"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_item" ADD CONSTRAINT "line_item_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_item" ADD CONSTRAINT "line_item_section_id_section_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."section"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_item" ADD CONSTRAINT "line_item_category_id_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."category"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_item" ADD CONSTRAINT "line_item_grading_period_id_grading_period_id_fk" FOREIGN KEY ("grading_period_id") REFERENCES "public"."grading_period"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result" ADD CONSTRAINT "result_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result" ADD CONSTRAINT "result_line_item_id_line_item_id_fk" FOREIGN KEY ("line_item_id") REFERENCES "public"."line_item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result" ADD CONSTRAINT "result_student_id_person_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission" ADD CONSTRAINT "submission_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission" ADD CONSTRAINT "submission_line_item_id_line_item_id_fk" FOREIGN KEY ("line_item_id") REFERENCES "public"."line_item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission" ADD CONSTRAINT "submission_student_id_person_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "line_item_section_id_due_at_index" ON "line_item" USING btree ("section_id","due_at");--> statement-breakpoint
CREATE INDEX "result_student_id_index" ON "result" USING btree ("student_id");