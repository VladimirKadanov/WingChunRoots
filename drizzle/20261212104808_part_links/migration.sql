CREATE TABLE "part_teaching" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"teacher_person_id" uuid NOT NULL,
	"student_person_id" uuid NOT NULL,
	"part" text NOT NULL,
	"from_year" integer,
	"to_year" integer,
	"certainty" text DEFAULT 'documented' NOT NULL,
	"public_source" text,
	"source_note" text NOT NULL,
	"created_by_user_id" uuid,
	"idempotency_key" text,
	"ended_at" timestamp with time zone,
	"ended_by_user_id" uuid,
	"end_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "part_teaching_not_self" CHECK ("teacher_person_id" <> "student_person_id"),
	CONSTRAINT "part_teaching_part_length" CHECK (char_length("part") BETWEEN 1 AND 80),
	CONSTRAINT "part_teaching_certainty_check" CHECK ("certainty" IN ('documented', 'traditional', 'disputed')),
	CONSTRAINT "part_teaching_public_source_length" CHECK ("public_source" IS NULL OR char_length("public_source") BETWEEN 1 AND 300),
	CONSTRAINT "part_teaching_source_note_length" CHECK (char_length("source_note") BETWEEN 1 AND 2000),
	CONSTRAINT "part_teaching_end_reason_length" CHECK ("end_reason" IS NULL OR char_length("end_reason") BETWEEN 1 AND 2000),
	CONSTRAINT "part_teaching_years" CHECK ("to_year" IS NULL OR ("from_year" IS NOT NULL AND "to_year" >= "from_year")),
	CONSTRAINT "part_teaching_ended" CHECK (("ended_at" IS NULL) = ("end_reason" IS NULL)),
	CONSTRAINT "part_teaching_idempotency_key_format" CHECK ("idempotency_key" IS NULL OR "idempotency_key" ~ '^[A-Za-z0-9_-]{8,64}$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "part_teaching_active_key" ON "part_teaching" ("teacher_person_id","student_person_id",lower("part")) WHERE "ended_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "part_teaching_idempotency_key" ON "part_teaching" ("created_by_user_id","idempotency_key") WHERE "idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "part_teaching_student_person_id_idx" ON "part_teaching" ("student_person_id");--> statement-breakpoint
CREATE INDEX "part_teaching_created_by_user_id_idx" ON "part_teaching" ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "part_teaching_ended_by_user_id_idx" ON "part_teaching" ("ended_by_user_id");--> statement-breakpoint
ALTER TABLE "part_teaching" ADD CONSTRAINT "part_teaching_teacher_person_id_person_id_fkey" FOREIGN KEY ("teacher_person_id") REFERENCES "person"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "part_teaching" ADD CONSTRAINT "part_teaching_student_person_id_person_id_fkey" FOREIGN KEY ("student_person_id") REFERENCES "person"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "part_teaching" ADD CONSTRAINT "part_teaching_created_by_user_id_auth_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "auth_user"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "part_teaching" ADD CONSTRAINT "part_teaching_ended_by_user_id_auth_user_id_fkey" FOREIGN KEY ("ended_by_user_id") REFERENCES "auth_user"("id") ON DELETE RESTRICT;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "part_teaching" TO app_rw;--> statement-breakpoint
REVOKE ALL ON TABLE "part_teaching" FROM app_public_ro;
