CREATE TYPE "public"."attendance_status" AS ENUM('present', 'absent', 'tardy', 'excused');--> statement-breakpoint
CREATE TABLE "attendance_mark" (
	"id" text PRIMARY KEY NOT NULL,
	"school_id" text NOT NULL,
	"student_id" text NOT NULL,
	"section_id" text,
	"date" date NOT NULL,
	"status" "attendance_status" NOT NULL,
	"reason" text,
	"from_section_id" text
);
--> statement-breakpoint
ALTER TABLE "school" ADD COLUMN "attendance_codes" "attendance_status"[] DEFAULT '{"present","absent","tardy","excused"}' NOT NULL;--> statement-breakpoint
ALTER TABLE "attendance_mark" ADD CONSTRAINT "attendance_mark_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_mark" ADD CONSTRAINT "attendance_mark_student_id_person_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_mark" ADD CONSTRAINT "attendance_mark_section_id_section_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."section"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_mark_date_section_id_index" ON "attendance_mark" USING btree ("date","section_id");--> statement-breakpoint
CREATE INDEX "attendance_mark_student_id_date_index" ON "attendance_mark" USING btree ("student_id","date");