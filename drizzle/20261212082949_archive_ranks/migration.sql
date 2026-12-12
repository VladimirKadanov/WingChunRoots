-- Generated migration with custom SQL (tester feedback 2026-12-12; docs/adr/0094-archive-ranks.md):
-- - passport_rank.description: what a rank means or where it is recorded (optional, at most 500).
-- - passport_rank.by_archive: a rank the archive's staff recorded on a record without an owner
--   (never with a teacher or an organization); only these change through archiveEditor.setRanks.
-- - v_public_passport.description and by_archive appended at the end (NULL and false for every kind
--   but a rank). CREATE OR REPLACE VIEW keeps the existing columns and their order; the filters are
--   unchanged.
-- SQL compatible with PostgreSQL 16+ (plan §3.2).
ALTER TABLE "passport_rank" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "passport_rank" ADD COLUMN "by_archive" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "passport_rank" ADD CONSTRAINT "passport_rank_description_length" CHECK ("description" IS NULL OR char_length("description") BETWEEN 1 AND 500);--> statement-breakpoint
ALTER TABLE "passport_rank" ADD CONSTRAINT "passport_rank_archive_has_no_writer" CHECK (NOT "by_archive" OR ("teacher_person_id" IS NULL AND "organization_id" IS NULL));--> statement-breakpoint
CREATE OR REPLACE VIEW "v_public_passport" WITH (security_barrier = true) AS
SELECT
  'rank'::text AS "kind",
  r."id",
  r."person_id",
  r."awarded_on" AS "on_date",
  r."precision",
  r."rank" AS "title",
  NULL::text AS "progress",
  o."slug" AS "organization_slug",
  o."name" AS "organization_name",
  NULL::uuid AS "examiner_person_id",
  NULL::text AS "examiner_slug",
  NULL::text AS "examiner_name",
  NULL::text AS "examiner_lang",
  tp."id" AS "teacher_person_id",
  tp."slug" AS "teacher_slug",
  tp."display_name" AS "teacher_name",
  (SELECT n."lang" FROM "person_name" n WHERE n."person_id" = tp."id" AND n."is_primary" LIMIT 1) AS "teacher_lang",
  NULL::text AS "event_slug",
  NULL::text AS "event_kind",
  NULL::text AS "certificate_sha256",
  NULL::integer AS "certificate_width",
  NULL::integer AS "certificate_height",
  r."created_at",
  r."description" AS "description",
  r."by_archive" AS "by_archive"
FROM "passport_rank" r
JOIN "v_public_person" p ON p."id" = r."person_id"
LEFT JOIN "v_public_organization" o ON o."id" = r."organization_id"
LEFT JOIN "v_public_person" tp ON tp."id" = r."teacher_person_id"
WHERE r."status" = 'active' AND r."visibility" = 'public'
UNION ALL
SELECT
  'exam'::text,
  x."id",
  x."person_id",
  x."exam_on",
  x."precision",
  x."awarded_rank",
  NULL::text,
  o."slug",
  o."name",
  ep."id",
  ep."slug",
  ep."display_name",
  (SELECT n."lang" FROM "person_name" n WHERE n."person_id" = ep."id" AND n."is_primary" LIMIT 1),
  tp."id",
  tp."slug",
  tp."display_name",
  (SELECT n."lang" FROM "person_name" n WHERE n."person_id" = tp."id" AND n."is_primary" LIMIT 1),
  NULL::text,
  NULL::text,
  NULL::text,
  NULL::integer,
  NULL::integer,
  x."created_at",
  NULL::text,
  false
FROM "passport_exam" x
JOIN "v_public_person" p ON p."id" = x."person_id"
LEFT JOIN "v_public_organization" o ON o."id" = x."organization_id"
LEFT JOIN "v_public_person" ep ON ep."id" = x."examiner_person_id"
LEFT JOIN "v_public_person" tp ON tp."id" = x."teacher_person_id"
WHERE x."status" = 'active' AND x."visibility" = 'public'
UNION ALL
SELECT
  'skill'::text,
  k."id",
  k."person_id",
  k."since_on",
  k."precision",
  k."name",
  k."progress",
  o."slug",
  o."name",
  NULL::uuid,
  NULL::text,
  NULL::text,
  NULL::text,
  tp."id",
  tp."slug",
  tp."display_name",
  (SELECT n."lang" FROM "person_name" n WHERE n."person_id" = tp."id" AND n."is_primary" LIMIT 1),
  NULL::text,
  NULL::text,
  NULL::text,
  NULL::integer,
  NULL::integer,
  k."created_at",
  NULL::text,
  false
FROM "passport_skill" k
JOIN "v_public_person" p ON p."id" = k."person_id"
LEFT JOIN "v_public_organization" o ON o."id" = k."organization_id"
LEFT JOIN "v_public_person" tp ON tp."id" = k."teacher_person_id"
WHERE k."status" = 'active' AND k."visibility" = 'public'
UNION ALL
SELECT
  'certificate'::text,
  c."id",
  c."person_id",
  c."issued_on",
  c."precision",
  c."title",
  NULL::text,
  NULL::text,
  NULL::text,
  NULL::uuid,
  NULL::text,
  NULL::text,
  NULL::text,
  NULL::uuid,
  NULL::text,
  NULL::text,
  NULL::text,
  NULL::text,
  NULL::text,
  c."sha256",
  c."width",
  c."height",
  c."created_at",
  NULL::text,
  false
FROM "passport_certificate" c
JOIN "v_public_person" p ON p."id" = c."person_id"
WHERE c."status" = 'active' AND c."visibility" = 'public'
UNION ALL
SELECT
  'attendance'::text,
  a."id",
  a."person_id",
  (e."starts_at" AT TIME ZONE e."timezone")::date,
  'day'::text,
  e."title",
  NULL::text,
  NULL::text,
  NULL::text,
  NULL::uuid,
  NULL::text,
  NULL::text,
  NULL::text,
  tp."id",
  tp."slug",
  tp."display_name",
  (SELECT n."lang" FROM "person_name" n WHERE n."person_id" = tp."id" AND n."is_primary" LIMIT 1),
  e."slug",
  e."kind",
  NULL::text,
  NULL::integer,
  NULL::integer,
  a."created_at",
  NULL::text,
  false
FROM "event_attendance" a
JOIN "v_public_person" p ON p."id" = a."person_id"
JOIN "v_public_event" e ON e."id" = a."event_id" AND e."status" = 'published'
LEFT JOIN "v_public_person" tp ON tp."id" = a."teacher_person_id"
WHERE a."status" = 'active' AND a."visibility" = 'public';
