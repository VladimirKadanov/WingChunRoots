CREATE TABLE "person_photo_person" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"photo_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"added_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "person_photo" ADD COLUMN "taken_year" integer;--> statement-breakpoint
ALTER TABLE "person_photo" ADD COLUMN "taken_place" text;--> statement-breakpoint
ALTER TABLE "bibliography_entry" ADD COLUMN "library_listed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "person_photo_person_key" ON "person_photo_person" ("photo_id","person_id");--> statement-breakpoint
CREATE INDEX "person_photo_person_person_id_idx" ON "person_photo_person" ("person_id");--> statement-breakpoint
CREATE INDEX "person_photo_person_added_by_user_id_idx" ON "person_photo_person" ("added_by_user_id");--> statement-breakpoint
ALTER TABLE "person_photo_person" ADD CONSTRAINT "person_photo_person_photo_id_person_photo_id_fkey" FOREIGN KEY ("photo_id") REFERENCES "person_photo"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "person_photo_person" ADD CONSTRAINT "person_photo_person_person_id_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "person"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "person_photo_person" ADD CONSTRAINT "person_photo_person_added_by_user_id_auth_user_id_fkey" FOREIGN KEY ("added_by_user_id") REFERENCES "auth_user"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "person_photo" ADD CONSTRAINT "person_photo_taken_year_range" CHECK ("taken_year" IS NULL OR "taken_year" BETWEEN 1840 AND 2100);--> statement-breakpoint
ALTER TABLE "person_photo" ADD CONSTRAINT "person_photo_taken_place_length" CHECK ("taken_place" IS NULL OR char_length("taken_place") BETWEEN 1 AND 120);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "person_photo_person" TO app_rw;--> statement-breakpoint
REVOKE ALL ON TABLE "person_photo_person" FROM app_public_ro;