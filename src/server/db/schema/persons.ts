// People and their names (plan §6.2, §5.3). A person is an archival record, separate from the
// login account (auth_user, M02): historical and unclaimed people exist without one, and an
// account gets its own record at onboarding (stewardship = self, claimed_by_user_id).

import { sql } from 'drizzle-orm';
import { type AnyPgColumn, boolean, check, date, doublePrecision, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { authUser } from './auth';
import { reviewCase } from './evidence';
import { lineage, teachingRelationship } from './lineage';
import { place } from './schools';
import {
  CLAIM_STATUSES,
  deletedAt,
  idColumn,
  inList,
  INVITATION_STATUSES,
  LIFE_STATUSES,
  LIVING_CONSENT_GIVERS,
  LIVING_CONSENT_NOTE_MAX,
  NAME_KEY_KINDS,
  NAME_KINDS,
  PERSON_KINDS,
  PHOTO_CAPTION_MAX,
  PHOTO_FULL_MAX_SIDE,
  PHOTO_PLACE_MAX,
  PHOTO_REASON_MAX,
  PHOTO_STATUSES,
  PHOTO_YEAR_MIN,
  ROMANIZATIONS,
  STEWARDSHIPS,
  timestamps,
  VISIBILITIES,
  PROFILE_LINK_LABEL_MAX,
  PROFILE_LINK_URL_MAX,
  PROFILE_LINKS_MAX,
  PROFILE_VIDEO_TITLE_MAX,
  PROFILE_VIDEOS_MAX,
  PERSON_ERA_MAX,
  PERSON_YEAR_MAX,
  PERSON_YEAR_MIN,
  VIDEO_PROVIDERS,
  VIDEO_THUMBNAIL_STATUSES,
} from './common';

/** `demo-root-a`, `demo-hub-a`: lowercase ASCII words joined by single hyphens. */
export const SLUG_PATTERN = '^[a-z0-9]+(-[a-z0-9]+)*$';

export const person = pgTable(
  'person',
  {
    id: idColumn(),
    slug: text('slug').notNull(),
    kind: text('kind', { enum: PERSON_KINDS }).notNull(),
    lifeStatus: text('life_status', { enum: LIFE_STATUSES }).notNull().default('unknown'),
    stewardship: text('stewardship', { enum: STEWARDSHIPS }).notNull().default('unclaimed'),
    // DEFAULT D03: a record is private to the people involved until one of its relationships is
    // verified, or until its own claimed owner publishes it. Review 2026-11-14: a person with an
    // account is published only while their latest publication consent is a grant, and a record whose
    // life status is unknown is never published (the CHECK person_unknown_not_public below).
    visibility: text('visibility', { enum: VISIBILITIES }).notNull().default('involved_only'),
    claimedByUserId: uuid('claimed_by_user_id').references(() => authUser.id, { onDelete: 'restrict' }),
    createdByUserId: uuid('created_by_user_id').references(() => authUser.id, { onDelete: 'restrict' }),
    // ISO 3166-1 alpha-2 country of residence or activity, when known.
    countryCode: text('country_code'),
    // City of residence or activity from the GeoNames excerpt (onboarding, M02), when known.
    placeId: uuid('place_id').references(() => place.id, { onDelete: 'set null' }),
    // The year this person started training, as they state it (onboarding, M02).
    trainingStartYear: integer('training_start_year'),
    // Private and not collected in the pilot (D16); the public role never sees it.
    birthDate: date('birth_date'),
    // Journey review 2026-11-26 (P1-3, ADR 0077): the era of a historical record as the archive
    // words it ("d. 1901", "active 1850s to 1880s"); public. Living people have none.
    eraText: text('era_text'),
    // Walkthrough 2026-12-11 (owner decision, ADR 0093): the years of birth and death of a historical
    // record; public through v_public_person.birth_year and death_year. A living
    // person has none (birth_date above stays private and unused).
    birthYear: integer('birth_year'),
    deathYear: integer('death_year'),
    // Journey review 2026-11-26 (P2-1, ADR 0079): the member said "I'm new to Wing Chun" at
    // onboarding; the dashboard keeps a beginner's steps until a teacher is named. Private.
    newToWingChun: boolean('new_to_wing_chun').notNull().default(false),
    // M14: the current profile photo (person_photo, status active), or none. v_public_person
    // shows it only for a public person (docs/adr/0016-profile-photos.md).
    photoId: uuid('photo_id').references((): AnyPgColumn => personPhoto.id, { onDelete: 'set null' }),
    // Review 2026-11 (docs/adr/0030-takedown-suspension-erasure.md): a staff take-down. While
    // taken_down_at is set the record is involved_only (the CHECK below), so every public surface
    // (the v_public_* views, search, lineage, photos) leaves it out, and nothing may publish it
    // again until staff restore it. taken_down_visibility is what it was before, for the restore.
    // Not deleted_at: the owner and the staff still open the record (deleted_at means "removed").
    takenDownAt: timestamp('taken_down_at', { withTimezone: true }),
    takenDownReason: text('taken_down_reason'),
    takenDownVisibility: text('taken_down_visibility', { enum: VISIBILITIES }),
    // ADR 0089 (owner decision 2026-11-27, decision 1): set when a moderator found an impersonation
    // report plausible. While it is set the profile says "Identity under review" instead of its
    // instructor badge, and its owner cannot approve students, rename, hide or erase it.
    identityHoldAt: timestamp('identity_hold_at', { withTimezone: true }),
    // Owner decision 2026-11-18 (docs/adr/0044-premium-student.md): the owner's choice "List me on
    // my school's page", off by default. It lists the person on a school's public members page
    // only while the person is public (v_public_person) and a confirmed link ties them to the school.
    schoolListing: boolean('school_listing').notNull().default(false),
    // Owner decision 2026-11-18 (docs/adr/0049-supporter-badge.md): the owner's choice "Show the
    // Supporter badge on my profile", off by default (DEFAULT ADR 0049). Shown only while the
    // person is public and the account's plan includes supporter_badge.
    supporterBadge: boolean('supporter_badge').notNull().default(false),
    // Owner decision 2026-12-29 (docs/adr/0107-home-daily-picks.md): whether the owner may be picked as
    // the home page's Sifu or student of the day. On by default: only a public profile with a photo
    // and a verified link is ever drawn, and what is shown is already public.
    homePicks: boolean('home_picks').notNull().default(true),
    ...timestamps(),
    deletedAt: deletedAt(),
  },
  (t) => [
    uniqueIndex('person_slug_key').on(t.slug),
    // One claimed record per account; many records have no account at all.
    uniqueIndex('person_claimed_by_user_id_key').on(t.claimedByUserId).where(sql`${t.claimedByUserId} IS NOT NULL`),
    index('person_visibility_idx').on(t.visibility),
    check('person_slug_format', sql`${t.slug} ~ ${sql.raw(`'${SLUG_PATTERN}'`)}`),
    check('person_kind_check', inList(t.kind.name, PERSON_KINDS)),
    check('person_life_status_check', inList(t.lifeStatus.name, LIFE_STATUSES)),
    check('person_era_text_length', sql`${t.eraText} IS NULL OR char_length(${t.eraText}) BETWEEN 1 AND ${sql.raw(String(PERSON_ERA_MAX))}`),
    check('person_birth_year_range', sql`${t.birthYear} IS NULL OR ${t.birthYear} BETWEEN ${sql.raw(String(PERSON_YEAR_MIN))} AND ${sql.raw(String(PERSON_YEAR_MAX))}`),
    check('person_death_year_range', sql`${t.deathYear} IS NULL OR ${t.deathYear} BETWEEN ${sql.raw(String(PERSON_YEAR_MIN))} AND ${sql.raw(String(PERSON_YEAR_MAX))}`),
    check('person_years_order', sql`${t.birthYear} IS NULL OR ${t.deathYear} IS NULL OR ${t.birthYear} <= ${t.deathYear}`),
    check('person_stewardship_check', inList(t.stewardship.name, STEWARDSHIPS)),
    check('person_visibility_check', inList(t.visibility.name, VISIBILITIES)),
    // A taken-down record is never public, whichever code path writes it (review 2026-11), and the
    // three hold columns are set together, with a reason.
    check(
      'person_taken_down_hidden',
      sql`${t.takenDownAt} IS NULL OR ${t.visibility} = 'involved_only'`,
    ),
    check(
      'person_taken_down_complete',
      sql`(${t.takenDownAt} IS NULL AND ${t.takenDownReason} IS NULL AND ${t.takenDownVisibility} IS NULL)
        OR (${t.takenDownAt} IS NOT NULL AND ${t.takenDownVisibility} IS NOT NULL AND ${t.takenDownReason} IS NOT NULL AND btrim(${t.takenDownReason}) <> '' AND length(${t.takenDownReason}) <= 500)`,
    ),
    check('person_taken_down_visibility_check', inList(t.takenDownVisibility.name, VISIBILITIES)),
    // Review 2026-11-14 (owner decision, docs/adr/0031-consent-and-living-gates.md): a person whose life
    // status is unknown is treated as living and is never public, whichever code path writes it,
    // until a reviewer has established from evidence that they have died (life_status = 'deceased').
    check('person_unknown_not_public', sql`${t.lifeStatus} <> 'unknown' OR ${t.visibility} = 'involved_only'`),
    // A self-stewarded record always belongs to an account.
    check('person_self_needs_account', sql`${t.stewardship} <> 'self' OR ${t.claimedByUserId} IS NOT NULL`),
    check('person_country_code_format', sql`${t.countryCode} IS NULL OR ${t.countryCode} ~ '^[A-Z]{2}$'`),
    check(
      'person_training_start_year_range',
      sql`${t.trainingStartYear} IS NULL OR ${t.trainingStartYear} BETWEEN 1900 AND 2100`,
    ),
    index('person_place_id_idx').on(t.placeId),
    index('person_created_by_user_id_idx').on(t.createdByUserId),
    index('person_photo_id_idx').on(t.photoId),
  ],
);

/**
 * M14 (docs/adr/0016-profile-photos.md): a profile photo of a person. The upload is decoded,
 * turned upright, stripped of every metadata block (EXIF with its GPS position), cropped to a
 * centred square and stored as WebP at the sizes of PHOTO_SIZES under `<storage_key>/<size>` in
 * the photo store, never in the evidence store (src/server/storage). The person's current photo is
 * person.photo_id and has status `active`; a replaced or removed photo keeps its row (who uploaded
 * and who removed it, for the audit trail) while its files are deleted.
 */
export const personPhoto = pgTable(
  'person_photo',
  {
    id: idColumn(),
    personId: uuid('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    // `photos/<48 hex digits>` from 24 random bytes: nothing in it comes from the file or the person.
    storageKey: text('storage_key').notNull(),
    // SHA-256 of the stored 512 px rendition: the content hash in the photo's address.
    sha256: text('sha256').notNull(),
    // SHA-256 of the uploaded original (never stored itself). Cleared when the account is deleted
    // (M14 review): nothing then ties the row to the file that was uploaded.
    originalSha256: text('original_sha256'),
    // The largest rendition stored: a square of this side (at most 512, at least PHOTO_MIN_SIDE).
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    status: text('status', { enum: PHOTO_STATUSES }).notNull().default('active'),
    uploadedByUserId: uuid('uploaded_by_user_id').references(() => authUser.id, { onDelete: 'set null' }),
    removedByUserId: uuid('removed_by_user_id').references(() => authUser.id, { onDelete: 'set null' }),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    // Staff removal only: the reason, for staff and the audit log (never shown publicly).
    removalReason: text('removal_reason'),
    // M16 (docs/adr/0019-galleries.md): the owner's caption (the viewer's alt text), the order in
    // the gallery (smallest first) and the size of the `full` rendition, the whole photo at most
    // PHOTO_FULL_MAX_SIDE on its longer side; null for a photo stored before M16 (512 px only).
    caption: text('caption'),
    // ADR 0104: the year the photo was taken and the place, as the archive records them.
    takenYear: integer('taken_year'),
    takenPlace: text('taken_place'),
    position: integer('position').notNull().default(0),
    fullWidth: integer('full_width'),
    fullHeight: integer('full_height'),
    // ADR 0103: the part of the photo its squares show, as shares of the upright photo
    // (src/lib/photo-crop.ts); all three null while it is the centred square.
    cropX: doublePrecision('crop_x'),
    cropY: doublePrecision('crop_y'),
    cropSize: doublePrecision('crop_size'),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('person_photo_storage_key_key').on(t.storageKey),
    // M16: the gallery of a person, in its order.
    index('person_photo_gallery_idx').on(t.personId, t.position).where(sql`${t.status} IN ('active', 'gallery')`),
    check('person_photo_caption_length', sql`${t.caption} IS NULL OR char_length(${t.caption}) BETWEEN 1 AND ${sql.raw(String(PHOTO_CAPTION_MAX))}`),
    check('person_photo_taken_year_range', sql`${t.takenYear} IS NULL OR ${t.takenYear} BETWEEN ${sql.raw(String(PHOTO_YEAR_MIN))} AND ${sql.raw(String(PERSON_YEAR_MAX))}`),
    check('person_photo_taken_place_length', sql`${t.takenPlace} IS NULL OR char_length(${t.takenPlace}) BETWEEN 1 AND ${sql.raw(String(PHOTO_PLACE_MAX))}`),
    check(
      'person_photo_full_size',
      sql`(${t.fullWidth} IS NULL AND ${t.fullHeight} IS NULL) OR (${t.fullWidth} BETWEEN 1 AND ${sql.raw(String(PHOTO_FULL_MAX_SIDE))} AND ${t.fullHeight} BETWEEN 1 AND ${sql.raw(String(PHOTO_FULL_MAX_SIDE))})`,
    ),
    check(
      'person_photo_crop',
      sql`(${t.cropX} IS NULL AND ${t.cropY} IS NULL AND ${t.cropSize} IS NULL) OR (${t.cropX} IS NOT NULL AND ${t.cropY} IS NOT NULL AND ${t.cropSize} IS NOT NULL AND ${t.cropX} BETWEEN 0 AND 1 AND ${t.cropY} BETWEEN 0 AND 1 AND ${t.cropSize} > 0 AND ${t.cropSize} <= 1)`,
    ),
    // One current photo per person.
    uniqueIndex('person_photo_one_active_key').on(t.personId).where(sql`${t.status} = 'active'`),
    index('person_photo_person_id_idx').on(t.personId),
    index('person_photo_uploaded_by_user_id_idx').on(t.uploadedByUserId),
    index('person_photo_removed_by_user_id_idx').on(t.removedByUserId),
    check('person_photo_status_check', inList(t.status.name, PHOTO_STATUSES)),
    check('person_photo_storage_key_format', sql`${t.storageKey} ~ '^photos/[0-9a-f]{48}$'`),
    check('person_photo_sha256_format', sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    check('person_photo_original_sha256_format', sql`${t.originalSha256} IS NULL OR ${t.originalSha256} ~ '^[0-9a-f]{64}$'`),
    check('person_photo_square', sql`${t.width} = ${t.height} AND ${t.width} BETWEEN 96 AND 512`),
    check('person_photo_size_check', sql`${t.sizeBytes} > 0`),
    check('person_photo_removed_has_time', sql`${t.status} <> 'removed' OR ${t.removedAt} IS NOT NULL`),
    check('person_photo_reason_length', sql`${t.removalReason} IS NULL OR char_length(${t.removalReason}) BETWEEN 1 AND ${sql.raw(String(PHOTO_REASON_MAX))}`),
  ],
);

/**
 * ADR 0104 (owner decision 2026-12-27): a person seen in a photo, named by the archive's staff. Naming a
 * living person needs no consent (owner decision); a person who is not public is never shown.
 */
export const personPhotoPerson = pgTable(
  'person_photo_person',
  {
    id: idColumn(),
    photoId: uuid('photo_id')
      .notNull()
      .references(() => personPhoto.id, { onDelete: 'cascade' }),
    personId: uuid('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    addedByUserId: uuid('added_by_user_id').references(() => authUser.id, { onDelete: 'restrict' }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('person_photo_person_key').on(t.photoId, t.personId),
    index('person_photo_person_person_id_idx').on(t.personId),
    index('person_photo_person_added_by_user_id_idx').on(t.addedByUserId),
  ],
);

/**
 * Every spelling of a person's name (plan §5.3): a value with its script (ISO 15924: Latn, Hant,
 * Hans, Cyrl, ...), language tag (BCP 47) and romanization system. Exactly one name per person
 * is the primary display name, which must be a Latin-script name (CHECK here; the "exactly one"
 * part is validated by the service and by the seed's integration test).
 */
export const personName = pgTable(
  'person_name',
  {
    id: idColumn(),
    personId: uuid('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: NAME_KINDS }).notNull().default('name'),
    value: text('value').notNull(),
    script: text('script').notNull(),
    lang: text('lang').notNull(),
    romanization: text('romanization', { enum: ROMANIZATIONS }),
    isPrimary: boolean('is_primary').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    index('person_name_person_id_idx').on(t.personId),
    uniqueIndex('person_name_one_primary_key').on(t.personId).where(sql`${t.isPrimary}`),
    check('person_name_kind_check', inList(t.kind.name, NAME_KINDS)),
    check(
      'person_name_romanization_check',
      sql`${t.romanization} IS NULL OR ${inList(t.romanization.name, ROMANIZATIONS)}`,
    ),
    check('person_name_script_format', sql`${t.script} ~ '^[A-Z][a-z]{3}$'`),
    check('person_name_lang_format', sql`${t.lang} ~ '^[a-z]{2,3}(-[A-Za-z0-9]{1,8})*$'`),
    check('person_name_value_not_blank', sql`btrim(${t.value}) <> ''`),
    // The primary display name is mandatory Latin script (plan §5.3).
    check('person_name_primary_is_latin', sql`NOT ${t.isPrimary} OR (${t.script} = 'Latn' AND ${t.kind} = 'name')`),
  ],
);

/**
 * Normalised search keys (plan §6.2): Latin without diacritics, Jyutping and pinyin without
 * tones, folded Traditional/Simplified characters, and Hong Kong spellings (`alias`). Written by
 * src/server/search/store.ts whenever a person's names change (M07); `source` says how each key
 * was made (`name`, `bg_streamlined`, `pinyin-pro`, `alias:hk-spelling`, ...). A key is never
 * shown: a match shows the stored name it came from.
 */
export const personNameKey = pgTable(
  'person_name_key',
  {
    id: idColumn(),
    personId: uuid('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    personNameId: uuid('person_name_id')
      .notNull()
      .references(() => personName.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    keyKind: text('key_kind', { enum: NAME_KEY_KINDS }).notNull(),
    isPrimary: boolean('is_primary').notNull().default(false),
    source: text('source').notNull().default('name'),
    ...timestamps(),
  },
  (t) => [
    index('person_name_key_person_id_idx').on(t.personId),
    index('person_name_key_person_name_id_idx').on(t.personNameId),
    index('person_name_key_trgm_idx').using('gin', t.key.op('gin_trgm_ops')),
    index('person_name_key_prefix_idx').on(t.key.op('text_pattern_ops')),
    check('person_name_key_kind_check', inList(t.keyKind.name, NAME_KEY_KINDS)),
    check('person_name_key_not_blank', sql`${t.key} <> ''`),
  ],
);

/**
 * Journey review P2-10 (docs/adr/0086-archive-duplicates.md): the address of a record merged into
 * another one. /people/<from_slug> answers with a permanent redirect to the kept record while that
 * one is public. Staff only; the record itself keeps its slug with deleted_at set.
 */
export const personRedirect = pgTable(
  'person_redirect',
  {
    fromSlug: text('from_slug').primaryKey(),
    personId: uuid('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('person_redirect_person_id_idx').on(t.personId)],
);

/** Biographies, one per language tag. */
export const personBio = pgTable(
  'person_bio',
  {
    id: idColumn(),
    personId: uuid('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    lang: text('lang').notNull(),
    body: text('body').notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('person_bio_person_lang_key').on(t.personId, t.lang),
    check('person_bio_lang_format', sql`${t.lang} ~ '^[a-z]{2,3}(-[A-Za-z0-9]{1,8})*$'`),
  ],
);

/**
 * ADR 0047: the links of a featured profile (Premium Student, Professional Sifu), in order: a label
 * and an https address. Shown on the public profile only while the plan includes them; kept on a
 * lower plan (DEFAULT D08). Staff remove one with a reason (audited, the owner is told).
 */
export const personLink = pgTable(
  'person_link',
  {
    id: idColumn(),
    personId: uuid('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    label: text('label').notNull(),
    url: text('url').notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('person_link_person_position_key').on(t.personId, t.position),
    check('person_link_position_range', sql`${t.position} BETWEEN 0 AND ${sql.raw(String(PROFILE_LINKS_MAX - 1))}`),
    check('person_link_label_length', sql`char_length(${t.label}) BETWEEN 1 AND ${sql.raw(String(PROFILE_LINK_LABEL_MAX))}`),
    check('person_link_url_https', sql`${t.url} ~ '^https://' AND char_length(${t.url}) <= ${sql.raw(String(PROFILE_LINK_URL_MAX))}`),
  ],
);

/**
 * ADR 0050: the videos of a profile (Premium Student 2, Professional Sifu 20): a link to a YouTube
 * or Vimeo video, stored as the provider and its id only (never a free address), with a title, in
 * order. Shown only while the person is public and only as many as the plan includes; kept on a
 * lower plan (DEFAULT D08). Staff remove one with a reason (audited, the owner is told).
 */
export const personVideo = pgTable(
  'person_video',
  {
    id: idColumn(),
    personId: uuid('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    provider: text('provider', { enum: VIDEO_PROVIDERS }).notNull(),
    videoId: text('video_id').notNull(),
    title: text('title').notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('person_video_person_position_key').on(t.personId, t.position),
    check('person_video_position_range', sql`${t.position} BETWEEN 0 AND ${sql.raw(String(PROFILE_VIDEOS_MAX - 1))}`),
    check('person_video_provider_check', inList(t.provider.name, VIDEO_PROVIDERS)),
    check('person_video_id_format', sql`(${t.provider} = 'youtube' AND ${t.videoId} ~ '^[A-Za-z0-9_-]{11}$') OR (${t.provider} = 'vimeo' AND ${t.videoId} ~ '^[0-9]{6,12}$')`),
    check('person_video_title_length', sql`char_length(${t.title}) BETWEEN 1 AND ${sql.raw(String(PROFILE_VIDEO_TITLE_MAX))}`),
  ],
);

/**
 * ADR 0102: the thumbnail of a YouTube or Vimeo video, fetched by the worker (src/server/jobs/
 * video-thumbnails.ts) and kept in the photo store, so a profile shows it from this site and a
 * visitor's browser never contacts the provider before Play. One row per video (provider and id),
 * shared by every profile that links it; a row no person_video names any more is deleted with its
 * file by the next pass. `ready`: the file is stored (`storage_key`, `sha256` of the WebP);
 * `missing`: the provider has no picture (a removed or private video), asked again after a day;
 * `failed`: the last attempt failed (network, an unreadable picture), asked again after an hour.
 */
export const videoThumbnail = pgTable(
  'video_thumbnail',
  {
    id: idColumn(),
    provider: text('provider', { enum: VIDEO_PROVIDERS }).notNull(),
    videoId: text('video_id').notNull(),
    status: text('status', { enum: VIDEO_THUMBNAIL_STATUSES }).notNull(),
    storageKey: text('storage_key'),
    sha256: text('sha256'),
    attempts: integer('attempts').notNull().default(0),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('video_thumbnail_video_key').on(t.provider, t.videoId),
    check('video_thumbnail_provider_check', inList(t.provider.name, VIDEO_PROVIDERS)),
    check('video_thumbnail_status_check', inList(t.status.name, VIDEO_THUMBNAIL_STATUSES)),
    check('video_thumbnail_id_format', sql`(${t.provider} = 'youtube' AND ${t.videoId} ~ '^[A-Za-z0-9_-]{11}$') OR (${t.provider} = 'vimeo' AND ${t.videoId} ~ '^[0-9]{6,12}$')`),
    check('video_thumbnail_file', sql`(${t.status} = 'ready') = (${t.storageKey} IS NOT NULL AND ${t.sha256} IS NOT NULL)`),
  ],
);

/**
 * ADR 0048: the private follows of the kung fu family (Premium Student, Professional Sifu). An
 * account follows a public person to hear of their new public ranks in the weekly digest. Follows
 * are never shown to anyone, not even the person followed; kept on a lower plan, but the digest
 * stops (DEFAULT D08).
 */
export const personFollow = pgTable(
  'person_follow',
  {
    id: idColumn(),
    followerUserId: uuid('follower_user_id')
      .notNull()
      .references(() => authUser.id, { onDelete: 'cascade' }),
    personId: uuid('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('person_follow_follower_person_key').on(t.followerUserId, t.personId), index('person_follow_person_idx').on(t.personId)],
);

/** A request by an account to take over a record (D04, D12; reviewed in M10b). */
export const personClaim = pgTable(
  'person_claim',
  {
    id: idColumn(),
    personId: uuid('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => authUser.id, { onDelete: 'cascade' }),
    status: text('status', { enum: CLAIM_STATUSES }).notNull().default('pending'),
    message: text('message'),
    /**
     * Owner decision 2026-12-21 (ADR 0099): the claimant has a profile of their own and asks for this
     * record to be joined to it (its links, names and biography move there, the record redirects).
     */
    joinOwnProfile: boolean('join_own_profile').notNull().default(false),
    reviewCaseId: uuid('review_case_id').references(() => reviewCase.id, { onDelete: 'set null' }),
    decidedByUserId: uuid('decided_by_user_id').references(() => authUser.id, { onDelete: 'restrict' }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    index('person_claim_person_id_idx').on(t.personId),
    index('person_claim_user_id_idx').on(t.userId),
    index('person_claim_decided_by_user_id_idx').on(t.decidedByUserId),
    uniqueIndex('person_claim_one_pending_key').on(t.personId, t.userId).where(sql`${t.status} = 'pending'`),
    check('person_claim_status_check', inList(t.status.name, CLAIM_STATUSES)),
  ],
);

/**
 * An invitation to a living teacher who has no account yet (relationship status awaiting_claim,
 * plan §6.7). The e-mail address is personal data; only a hash of the token is stored.
 */
export const invitation = pgTable(
  'invitation',
  {
    id: idColumn(),
    personId: uuid('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    relationshipId: uuid('relationship_id').references(() => teachingRelationship.id, { onDelete: 'set null' }),
    invitedByUserId: uuid('invited_by_user_id').references(() => authUser.id, { onDelete: 'restrict' }),
    // Erased 30 days after the invitation ends (retention job, docs/data-model.md §7); a pending
    // invitation always has one.
    email: text('email'),
    tokenHash: text('token_hash').notNull(),
    status: text('status', { enum: INVITATION_STATUSES }).notNull().default('pending'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    // M10b: the account that accepted the invitation (single use: set once, with accepted_at).
    acceptedByUserId: uuid('accepted_by_user_id').references(() => authUser.id, { onDelete: 'set null' }),
    // M10b (plan §5.6): the idempotency key of the student's form; the same key from the same
    // account sends no second invitation.
    idempotencyKey: text('idempotency_key'),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('invitation_token_hash_key').on(t.tokenHash),
    index('invitation_accepted_by_user_id_idx').on(t.acceptedByUserId),
    uniqueIndex('invitation_idempotency_key')
      .on(t.invitedByUserId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
    check('invitation_idempotency_key_format', sql`${t.idempotencyKey} IS NULL OR ${t.idempotencyKey} ~ '^[A-Za-z0-9_-]{8,64}$'`),
    check('invitation_accepted_has_account', sql`${t.status} <> 'accepted' OR ${t.acceptedAt} IS NOT NULL`),
    index('invitation_person_id_idx').on(t.personId),
    index('invitation_relationship_id_idx').on(t.relationshipId),
    index('invitation_invited_by_user_id_idx').on(t.invitedByUserId),
    check('invitation_status_check', inList(t.status.name, INVITATION_STATUSES)),
    check('invitation_token_hash_format', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check('invitation_pending_has_email', sql`${t.status} <> 'pending' OR ${t.email} IS NOT NULL`),
  ],
);

/**
 * Tester feedback 2026-12-16 (ADR 0098): the consent behind a living person's record that staff
 * entered (an elder who will not register): who agreed (the person or their family), a short note
 * (how and when it was given; staff only) and who recorded it. Without this row a living archive
 * record is never made public (publication.ts PERSON_MAY_BE_PUBLIC). Withdrawn consent is a
 * take-down of the record; the row is kept as the history. Only app_rw. The archive creates a
 * living record (kind living, stewardship unclaimed: claimable later) only with this row.
 */
export const livingRecordConsent = pgTable(
  'living_record_consent',
  {
    personId: uuid('person_id')
      .primaryKey()
      .references(() => person.id, { onDelete: 'cascade' }),
    consentFrom: text('consent_from', { enum: LIVING_CONSENT_GIVERS }).notNull(),
    note: text('note').notNull(),
    recordedByUserId: uuid('recorded_by_user_id').references(() => authUser.id, { onDelete: 'restrict' }),
    ...timestamps(),
  },
  (t) => [
    index('living_record_consent_recorded_by_user_id_idx').on(t.recordedByUserId),
    check('living_record_consent_consent_from_check', inList(t.consentFrom.name, LIVING_CONSENT_GIVERS)),
    check('living_record_consent_note_length', sql`char_length(${t.note}) BETWEEN 1 AND ${sql.raw(String(LIVING_CONSENT_NOTE_MAX))}`),
  ],
);

/** ADR 0107: what the home page features each day: a lineage, a Sifu and a student. */
export const DAILY_PICK_SLOTS = ['lineage', 'sifu', 'student'] as const;
export type DailyPickSlot = (typeof DAILY_PICK_SLOTS)[number];

/**
 * ADR 0107: the picks of a day (UTC), drawn by the worker (src/server/services/home-draw.ts): one
 * row per day and slot. The rows also say who was shown lately, so nobody is repeated too soon.
 * A row goes with its person or lineage; what the page shows is read again from the public views.
 */
export const dailyPick = pgTable(
  'daily_pick',
  {
    id: idColumn(),
    day: date('day', { mode: 'string' }).notNull(),
    slot: text('slot', { enum: DAILY_PICK_SLOTS }).notNull(),
    personId: uuid('person_id').references(() => person.id, { onDelete: 'cascade' }),
    lineageId: uuid('lineage_id').references((): AnyPgColumn => lineage.id, { onDelete: 'cascade' }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('daily_pick_day_slot_key').on(t.day, t.slot),
    index('daily_pick_person_id_idx').on(t.personId),
    index('daily_pick_lineage_id_idx').on(t.lineageId),
    check('daily_pick_slot_check', inList(t.slot.name, DAILY_PICK_SLOTS)),
    check('daily_pick_subject', sql`(${t.slot} = 'lineage') = (${t.lineageId} IS NOT NULL) AND (${t.slot} = 'lineage') = (${t.personId} IS NULL)`),
  ],
);
