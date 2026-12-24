CREATE TABLE "absence_reason" (
	"student_id" text NOT NULL,
	"date" date NOT NULL,
	"guardian_id" text NOT NULL,
	"school_id" text NOT NULL,
	"reason" text NOT NULL,
	"at" text NOT NULL,
	CONSTRAINT "absence_reason_student_id_date_guardian_id_pk" PRIMARY KEY("student_id","date","guardian_id")
);
--> statement-breakpoint
ALTER TABLE "school" ADD COLUMN "absence_reasons" text[] DEFAULT '{"Sick","Appointment","Family travel"}' NOT NULL;--> statement-breakpoint
ALTER TABLE "absence_reason" ADD CONSTRAINT "absence_reason_student_id_person_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_reason" ADD CONSTRAINT "absence_reason_guardian_id_person_id_fk" FOREIGN KEY ("guardian_id") REFERENCES "public"."person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_reason" ADD CONSTRAINT "absence_reason_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "absence_reason_date_index" ON "absence_reason" USING btree ("date");