CREATE TABLE "idempotent_request" (
	"person_id" text NOT NULL,
	"key" text NOT NULL,
	"status" integer,
	"body" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotent_request_person_id_key_pk" PRIMARY KEY("person_id","key")
);
