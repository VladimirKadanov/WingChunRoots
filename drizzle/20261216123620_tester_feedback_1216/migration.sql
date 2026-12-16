-- Generated migration with custom SQL (tester feedback 2026-12-16; docs/adr/0098-tester-feedback-1216.md):
-- - unknown_teacher: a person the sources show practised, whose teacher is not recorded.
-- - living_record_consent: the consent behind a living person's record entered by the archive.
-- - school_instructor.can_manage: a co-manager of a school listing.
-- - v_public_person: teacher_unknown, teacher_unknown_lineage_id and teacher_unknown_source appended
--   at the end; CREATE OR REPLACE VIEW keeps the existing columns and their order.
-- SQL compatible with PostgreSQL 16+ (plan §3.2).
CREATE TABLE "unknown_teacher" (
	"person_id" uuid PRIMARY KEY,
	"lineage_id" uuid,
	"staff_source" text NOT NULL,
	"public_source" text,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "unknown_teacher_staff_source_length" CHECK (char_length("staff_source") BETWEEN 1 AND 2000),
	CONSTRAINT "unknown_teacher_public_source_length" CHECK ("public_source" IS NULL OR char_length("public_source") BETWEEN 1 AND 300)
);
--> statement-breakpoint
CREATE TABLE "living_record_consent" (
	"person_id" uuid PRIMARY KEY,
	"consent_from" text NOT NULL,
	"note" text NOT NULL,
	"recorded_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "living_record_consent_consent_from_check" CHECK ("consent_from" IN ('person', 'family')),
	CONSTRAINT "living_record_consent_note_length" CHECK (char_length("note") BETWEEN 1 AND 500)
);
--> statement-breakpoint
ALTER TABLE "school_instructor" ADD COLUMN "can_manage" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "unknown_teacher_lineage_id_idx" ON "unknown_teacher" ("lineage_id");--> statement-breakpoint
CREATE INDEX "unknown_teacher_created_by_user_id_idx" ON "unknown_teacher" ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "living_record_consent_recorded_by_user_id_idx" ON "living_record_consent" ("recorded_by_user_id");--> statement-breakpoint
ALTER TABLE "unknown_teacher" ADD CONSTRAINT "unknown_teacher_person_id_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "person"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "unknown_teacher" ADD CONSTRAINT "unknown_teacher_lineage_id_lineage_id_fkey" FOREIGN KEY ("lineage_id") REFERENCES "lineage"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "unknown_teacher" ADD CONSTRAINT "unknown_teacher_created_by_user_id_auth_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "auth_user"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "living_record_consent" ADD CONSTRAINT "living_record_consent_person_id_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "person"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "living_record_consent" ADD CONSTRAINT "living_record_consent_recorded_by_user_id_auth_user_id_fkey" FOREIGN KEY ("recorded_by_user_id") REFERENCES "auth_user"("id") ON DELETE RESTRICT;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "unknown_teacher" TO app_rw;--> statement-breakpoint
REVOKE ALL ON TABLE "unknown_teacher" FROM app_public_ro;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "living_record_consent" TO app_rw;--> statement-breakpoint
REVOKE ALL ON TABLE "living_record_consent" FROM app_public_ro;--> statement-breakpoint
CREATE OR REPLACE VIEW "v_public_person" WITH (security_barrier = true) AS
SELECT
  p."id",
  p."slug",
  p."kind",
  p."life_status",
  p."stewardship",
  p."country_code",
  pn."value" AS "display_name",
  COALESCE(
    (SELECT jsonb_agg(
              jsonb_build_object('value', n."value", 'script', n."script", 'lang', n."lang",
                                 'kind', n."kind", 'romanization', n."romanization")
              ORDER BY n."sort_order", n."id")
       FROM "person_name" n
      WHERE n."person_id" = p."id" AND NOT n."is_primary"),
    '[]'::jsonb) AS "alt_names",
  (SELECT b."body" FROM "person_bio" b
    WHERE b."person_id" = p."id"
    ORDER BY (b."lang" = 'en') DESC, b."lang"
    LIMIT 1) AS "bio",
  p."created_at",
  p."updated_at",
  (SELECT pl."name" FROM "place" pl WHERE pl."id" = p."place_id") AS "city_name",
  -- M10b (DEFAULT D04/D13): the record of a Sifu account is an instructor, verified once an
  -- archivist approved an instructor_verification case for it; anyone else has none.
  CASE
    WHEN p."stewardship" = 'self' AND EXISTS (
           SELECT 1 FROM "auth_user" u WHERE u."id" = p."claimed_by_user_id" AND u."account_type" = 'sifu')
    THEN CASE
           WHEN EXISTS (
             SELECT 1 FROM "review_case" c
              WHERE c."person_id" = p."id" AND c."kind" = 'instructor_verification'
                AND c."status" = 'resolved' AND c."resolution" = 'approved'
                -- ADR 0089: a verification belongs to the account that asked for it, so it does not
                -- pass to the real person when an impersonated profile is moved to them.
                AND (c."opened_by_user_id" IS NULL OR c."opened_by_user_id" = p."claimed_by_user_id"))
           THEN 'verified'
           ELSE 'unverified'
         END
  END AS "instructor_status",
  -- M14: the current profile photo, only while it is active (a removed or replaced one never).
  (SELECT ph."id" FROM "person_photo" ph
    WHERE ph."id" = p."photo_id" AND ph."person_id" = p."id" AND ph."status" = 'active') AS "photo_id",
  (SELECT ph."sha256" FROM "person_photo" ph
    WHERE ph."id" = p."photo_id" AND ph."person_id" = p."id" AND ph."status" = 'active') AS "photo_sha256",
  -- Journey review 2026-11-26 (P1-3): the era of a historical record, as the archive words it.
  p."era_text",
  -- ADR 0089 (decision 1): a moderator found an impersonation report about this profile plausible;
  -- the profile says "Identity under review" instead of its instructor badge.
  (p."identity_hold_at" IS NOT NULL) AS "identity_hold",
  -- ADR 0093: the years of an archive record. Never those of an account's own profile.
  CASE WHEN p."kind" = 'historical' THEN p."birth_year" END AS "birth_year",
  CASE WHEN p."kind" = 'historical' THEN p."death_year" END AS "death_year",
  -- ADR 0098: the teacher is not recorded; the lineage while it exists, and the public source line.
  EXISTS (SELECT 1 FROM "unknown_teacher" ut WHERE ut."person_id" = p."id") AS "teacher_unknown",
  (SELECT l."id" FROM "unknown_teacher" ut JOIN "lineage" l ON l."id" = ut."lineage_id" AND l."deleted_at" IS NULL
    WHERE ut."person_id" = p."id") AS "teacher_unknown_lineage_id",
  (SELECT ut."public_source" FROM "unknown_teacher" ut WHERE ut."person_id" = p."id") AS "teacher_unknown_source"
FROM "person" p
JOIN "person_name" pn ON pn."person_id" = p."id" AND pn."is_primary"
WHERE p."visibility" = 'public' AND p."deleted_at" IS NULL;
