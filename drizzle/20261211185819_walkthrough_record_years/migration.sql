-- Generated migration with custom SQL (owner decision 2026-12-11; docs/adr/0093-archive-walkthrough.md):
-- - person.birth_year and person.death_year: the years of an archive record.
-- - v_public_person.birth_year and death_year appended at the end, for historical records only.
--   CREATE OR REPLACE VIEW keeps the existing columns and their order; the filters are unchanged.
-- SQL compatible with PostgreSQL 16+ (plan §3.2).
ALTER TABLE "person" ADD COLUMN "birth_year" integer;--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "death_year" integer;--> statement-breakpoint
ALTER TABLE "person" ADD CONSTRAINT "person_birth_year_range" CHECK ("birth_year" IS NULL OR "birth_year" BETWEEN 1000 AND 2100);--> statement-breakpoint
ALTER TABLE "person" ADD CONSTRAINT "person_death_year_range" CHECK ("death_year" IS NULL OR "death_year" BETWEEN 1000 AND 2100);--> statement-breakpoint
ALTER TABLE "person" ADD CONSTRAINT "person_years_order" CHECK ("birth_year" IS NULL OR "death_year" IS NULL OR "birth_year" <= "death_year");--> statement-breakpoint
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
  CASE WHEN p."kind" = 'historical' THEN p."death_year" END AS "death_year"
FROM "person" p
JOIN "person_name" pn ON pn."person_id" = p."id" AND pn."is_primary"
WHERE p."visibility" = 'public' AND p."deleted_at" IS NULL;
