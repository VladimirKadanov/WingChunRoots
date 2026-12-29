// Shared column helpers and the value sets of every status-like column (plan §6.2, §6.7).
//
// Status-like columns are `text` with a CHECK constraint rather than PostgreSQL enums: a later
// milestone can widen a CHECK in an append-only migration and use the new value in the same
// migration batch, which `ALTER TYPE ... ADD VALUE` does not allow inside the migrator's single
// transaction (docs/adr/0002-data-model.md).

import { sql, type SQL } from 'drizzle-orm';
import { timestamp, uuid } from 'drizzle-orm/pg-core';

import { uuidv7 } from '../ids';

/**
 * Primary key: UUIDv7 from the application ($defaultFn), with DEFAULT gen_random_uuid() as the
 * fallback for hand-written SQL. Never uuidv7() in SQL: PostgreSQL 16 lacks it (plan §3.2).
 */
export const idColumn = () => uuid('id').primaryKey().defaultRandom().$defaultFn(() => uuidv7());

/** created_at and updated_at on every table (plan §6.2). */
export const timestamps = () => ({
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

/** Soft delete, where a record must stay referable after removal (plan §6.2). */
export const deletedAt = () => timestamp('deleted_at', { withTimezone: true });

/** `<column> IN ('a', 'b', ...)` for a CHECK constraint. */
export function inList(column: SQL | string, values: readonly string[]): SQL {
  const col = typeof column === 'string' ? sql.identifier(column) : column;
  return sql`${col} IN (${sql.join(
    values.map((v) => sql.raw(`'${v.replaceAll("'", "''")}'`)),
    sql`, `,
  )})`;
}

// --- People (plan §6.2) ----------------------------------------------------------------------
export const PERSON_KINDS = ['living', 'historical'] as const;
export const LIFE_STATUSES = ['living', 'deceased', 'unknown'] as const;
export const STEWARDSHIPS = ['self', 'platform', 'unclaimed'] as const;
// DEFAULT D03: pending relationships and records created by a request stay involved_only.
export const VISIBILITIES = ['involved_only', 'public'] as const;
export const NAME_KINDS = ['name', 'alias', 'romanization'] as const;
export const ROMANIZATIONS = ['jyutping', 'pinyin', 'yale', 'hk_gov', 'bg_streamlined'] as const;
export const NAME_KEY_KINDS = ['latin', 'jyutping', 'pinyin', 'han', 'cyrillic', 'alias'] as const;
export const CLAIM_STATUSES = ['pending', 'approved', 'rejected', 'withdrawn'] as const;
export const INVITATION_STATUSES = ['pending', 'accepted', 'expired', 'revoked'] as const;

// --- Lineage (plan §6.2, §6.7) ------------------------------------------------------------------
export const RELATIONSHIP_STATUSES = [
  'pending_teacher',
  'awaiting_claim',
  'under_review',
  'verified',
  'rejected',
  'withdrawn',
  'in_arbitration',
  'revoked',
] as const;
/** Statuses covered by the partial unique index (teacher, student, lineage). */
export const ACTIVE_RELATIONSHIP_STATUSES = [
  'pending_teacher',
  'awaiting_claim',
  'under_review',
  'verified',
  'in_arbitration',
] as const;
/** The only statuses v_public_edge can show (with visibility = 'public'; DEFAULT D03). */
export const PUBLIC_RELATIONSHIP_STATUSES = ['verified', 'in_arbitration'] as const;
/** Statuses that may carry visibility = 'public': the relationship was verified at some point. */
export const PUBLISHABLE_RELATIONSHIP_STATUSES = ['verified', 'in_arbitration', 'revoked'] as const;
export const VERIFICATION_PATHS = ['teacher_approval', 'committee_review'] as const;
export const DATE_PRECISIONS = ['year', 'month', 'day', 'unknown'] as const;
/**
 * Journey review 2026-11-26 (P1-3, ADR 0077): how sure the archive is of a link it entered from
 * the record (not one a teacher confirmed): documented by sources of the time, a traditional
 * account (oral tradition, a school's own history), or disputed by historians.
 */
export const LINK_CERTAINTIES = ['documented', 'traditional', 'disputed'] as const;
export const PUBLIC_SOURCE_MAX = 300;
/** ADR 0095: the longest name of a part of the system one person taught another ("Long pole"). */
export const PART_TAUGHT_MAX = 80;
export const PERSON_ERA_MAX = 60;
/** Walkthrough 2026-12-11 (ADR 0093): the years of birth and death of a historical record. */
export const PERSON_YEAR_MIN = 1000;
export const PERSON_YEAR_MAX = 2100;

// --- Evidence and moderation (plan §6.2) -------------------------------------------------------
export const SCAN_STATUSES = ['pending', 'clean', 'rejected'] as const;
export const REVIEW_CASE_KINDS = [
  'historical_claim',
  'person_claim',
  'instructor_verification',
  'relationship_dispute',
  'profile_report',
  'school_listing',
  'deletion_request',
  // M15: an organization's application (organization-review.ts).
  'organization_application',
  // M25 (docs/adr/0028-governance.md): a successor's succession request, an evidence-based lineage
  // dispute report, an appeal of a decision, and a proposed change to a shared archival record.
  'succession_request',
  'lineage_report',
  'decision_appeal',
  'record_proposal',
  // Owner decisions 2026-11-27 (docs/adr/0089-impersonation-reports.md): "This account is
  // pretending to be me" (identity-reports.ts).
  'identity_report',
] as const;
export const REVIEW_CASE_STATUSES = ['open', 'in_review', 'needs_info', 'resolved', 'dismissed'] as const;
/** M10a: the statuses of a case that still waits for a decision. */
export const OPEN_REVIEW_CASE_STATUSES = ['open', 'in_review', 'needs_info'] as const;
export const REVIEW_RESOLUTIONS = ['approved', 'rejected'] as const;
/**
 * M10b: what a review_event records about a case: opened, assigned or unassigned, a question to its
 * parties (needs_info), evidence added, decided (approve, reject, dismiss) or withdrawn.
 */
export const REVIEW_EVENT_ACTIONS = ['open', 'assign', 'unassign', 'needs_info', 'evidence', 'approve', 'reject', 'dismiss', 'withdraw', 'reopen', 'hold', 'release'] as const;
export const REPORT_SUBJECTS = ['person', 'teaching_relationship', 'school', 'person_name'] as const;
/** M10b: the reasons of "Report profile" (plan §6.2; the milestone's In scope 4). */
export const REPORT_REASONS = ['copyright', 'spam', 'inappropriate', 'misleading'] as const;
/** M10b: the longest details text a report takes. */
export const REPORT_DETAILS_MAX = 1000;
export const REPORT_STATUSES = ['open', 'triaged', 'resolved', 'dismissed'] as const;
// DEFAULT D25: evidence files are at most 20 MB each, and at most 20 files per case (M10a).
export const EVIDENCE_MAX_BYTES = 20 * 1024 * 1024;
export const EVIDENCE_MAX_FILES_PER_CASE = 20;
/** M10a: the only types an evidence file can have, recognised by their magic bytes (plan §6.4). */
export const EVIDENCE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'video/mp4', 'video/webm'] as const;
/**
 * ADR 0089 (owner decision 2026-11-27, decision 2): a short video is a proof of an impersonation
 * report only. It is uploaded to that case alone, opens for its uploader and the administrators,
 * and is purged IDENTITY_VIDEO_KEEP_DAYS after the decision (decision 7).
 */
export const EVIDENCE_VIDEO_MIME_TYPES = ['video/mp4', 'video/webm'] as const;
export const EVIDENCE_VIDEO_MAX_BYTES = 50 * 1024 * 1024;
/** M10a: the longest stored file name of an evidence file. */
export const EVIDENCE_NAME_MAX = 200;

// --- Profile photos (milestone M14; docs/adr/0016-profile-photos.md) ---------------------------
/**
 * M14: a photo is the person's current one (`active`), was replaced by a newer upload (`replaced`)
 * or was removed by its owner or by staff (`removed`). M16: or it is one of the other photos of the
 * person's gallery (`gallery`). Only an active or a gallery photo is ever served.
 */
export const PHOTO_STATUSES = ['active', 'replaced', 'removed', 'gallery'] as const;
/**
 * M16 (docs/adr/0019-galleries.md): the statuses of a photo that is in the person's gallery: the
 * profile photo (`active`, at most one) and the gallery's other photos (`gallery`). Both count
 * against the plan's `photos` allowance (DEFAULT D07); both are served while the person is public.
 */
export const GALLERY_PHOTO_STATUSES = ['active', 'gallery'] as const;
/** M16: the longest caption of a gallery or school photo (the viewer's alt text and its caption). */
export const PHOTO_CAPTION_MAX = 200;
/** ADR 0104: when and where a photo was taken, and how many people it can name. */
export const PHOTO_YEAR_MIN = 1840;
export const PHOTO_PLACE_MAX = 120;
export const PHOTO_PEOPLE_MAX = 60;
/** ADR 0047: the links of a featured profile: how many, and the longest label and address. */
export const PROFILE_LINKS_MAX = 5;
export const PROFILE_LINK_LABEL_MAX = 60;
export const PROFILE_LINK_URL_MAX = 500;
/** ADR 0050: the providers of an embedded video, and the most videos any plan may show. */
export const VIDEO_PROVIDERS = ['youtube', 'vimeo'] as const;
export const PROFILE_VIDEOS_MAX = 20;
export const PROFILE_VIDEO_TITLE_MAX = 100;
/** ADR 0102: the state of a video's thumbnail (video_thumbnail.status). */
export const VIDEO_THUMBNAIL_STATUSES = ['ready', 'missing', 'failed'] as const;
/**
 * ADR 0100: the books and articles catalogue. What a work is, how it is tied to a person (the person
 * wrote it, it is about them, it mentions them), and the longest of each field. One work is entered
 * once and tied to every person it concerns.
 */
export const BIBLIOGRAPHY_KINDS = ['book', 'article', 'chapter', 'thesis', 'other'] as const;
export const BIBLIOGRAPHY_ROLES = ['author', 'about', 'mentioned'] as const;
export const BIBLIOGRAPHY_TITLE_MAX = 300;
export const BIBLIOGRAPHY_AUTHORS_MAX = 300;
export const BIBLIOGRAPHY_CONTAINER_MAX = 200;
export const BIBLIOGRAPHY_URL_MAX = 500;
export const BIBLIOGRAPHY_NOTE_MAX = 1000;
export const BIBLIOGRAPHY_YEAR_MIN = 1600;
/** The most works one profile lists. */
export const BIBLIOGRAPHY_PER_PERSON_MAX = 200;
/**
 * M16: the longest side of the `full` rendition of a gallery or school room photo, the one the
 * viewer shows (the whole photo, never cropped; never enlarged). DEFAULT, no D number.
 */
export const PHOTO_FULL_MAX_SIDE = 1280;
/** M14: the largest rendition the photo routes send (a larger object in the store is refused); M16: the whole photo is encoded to fit it. */
export const PHOTO_RENDITION_MAX_BYTES = 1024 * 1024;
/** M16: a school's photos: its logo (at most one) and the photos of its training rooms; ADR 0052: its banner (at most one). */
export const SCHOOL_PHOTO_KINDS = ['logo', 'room', 'banner'] as const;
/** ADR 0052: an organization's images: its logo and its banner, at most one of each. */
export const ORGANIZATION_PHOTO_KINDS = ['logo', 'banner'] as const;
/** ADR 0052: the longest "About" an organization writes for its public page. */
export const ORGANIZATION_ABOUT_MAX = 2000;
/** M16: a school photo is shown (`active`), was replaced by a newer logo (`replaced`) or was removed. */
export const SCHOOL_PHOTO_STATUSES = ['active', 'replaced', 'removed'] as const;
/**
 * DEFAULT D07 (M16): a school's room gallery holds at most 12 photos, apart from the logo and from
 * every person's `photos` allowance (docs/plan/questions/M16.md, question 1).
 */
export const SCHOOL_ROOM_PHOTOS_MAX = 12;
/** DEFAULT D07 (M14): an uploaded profile photo is at most 5 MB before processing. */
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
/** M14: the square sizes stored of every photo, in pixels: the card thumbnail and the profile. */
export const PHOTO_SIZES = [96, 512] as const;
/** M14: the shortest side an uploaded photo must have, in pixels (a smaller image is too blurred for the card). */
export const PHOTO_MIN_SIDE = 96;
/** M14: the longest removal reason staff can give. */
export const PHOTO_REASON_MAX = 1000;

// --- Schools and geography (plan §6.2) ----------------------------------------------------------
export const LOCATION_PRIVACIES = ['exact', 'city_only'] as const;
/**
 * M11: a listing is a draft, waits for review (a school_listing case of the review queue), then is
 * active. Only an active school can be public, and only while its pin is allowed (v_public_school:
 * DEFAULT D08/D18). `hidden` and `archived` are kept from M01 for moderation and removal.
 */
export const SCHOOL_STATUSES = ['draft', 'pending_review', 'active', 'hidden', 'archived'] as const;
/** M11: the forms a school teaches (the six forms of Wing Chun), stored by key, shown in English. */
export const SCHOOL_FORMS = ['siu_nim_tao', 'chum_kiu', 'biu_jee', 'muk_yan_jong', 'luk_dim_boon_kwan', 'baat_jaam_do'] as const;
export const SCHOOL_INSTRUCTOR_ROLES = ['head_instructor', 'instructor', 'assistant'] as const;
/**
 * Journey review P3-10 (ADR 0087): how an instructor came onto a school. `listed`: the head
 * instructor or one of their confirmed students (shown while that link holds); `invited`: another
 * member asked to teach there, not shown until they accept; `accepted`: they accepted.
 */
export const SCHOOL_INSTRUCTOR_STATUSES = ['listed', 'invited', 'accepted'] as const;
/**
 * M20 (docs/adr/0023-school-activity.md): the activity check of a listed school (specification
 * §7.3). `current` while its listing account edited or confirmed it within SCHOOL_AWAITING_DAYS;
 * `awaiting_confirmation` from day 90, when the owner is asked to confirm it (still public); `hidden`
 * from day 105, off every public answer (v_public_school) and never deleted. A confirmation or an
 * edit sets it back to `current` (DEFAULT D17, D18).
 */
export const SCHOOL_ACTIVITY_STAGES = ['current', 'awaiting_confirmation', 'hidden'] as const;
/** DEFAULT D17: a listed school waits for its owner's confirmation from this many days without activity. */
export const SCHOOL_AWAITING_DAYS = 90;
/** DEFAULT D17: its public pin and listing are hidden from this many days without activity. */
export const SCHOOL_HIDDEN_DAYS = 105;
/**
 * DEFAULT D17: the owner always has at least this many days between the request to confirm and the
 * hiding, also when the daily job ran late (a missed run never hides a school without notice).
 */
export const SCHOOL_CONFIRM_GRACE_DAYS = SCHOOL_HIDDEN_DAYS - SCHOOL_AWAITING_DAYS - 1;

// --- M21: schedule, fees, trial lessons and school stats (docs/adr/0024-trial-lessons.md) ---------
/** DEFAULT M21 (question 1): at most this many rows in a school's weekly schedule. */
export const SCHOOL_SCHEDULE_MAX = 30;
/** A schedule row's short label ("Beginners"). */
export const SCHOOL_SCHEDULE_LABEL_MAX = 60;
/** DEFAULT M21 (question 1): the fees are one short free text. */
export const SCHOOL_FEES_MAX = 500;
/** ISO weekdays: 1 is Monday, 7 is Sunday. */
export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
/**
 * A trial lesson inquiry: `open` until the school answers it (`answered`, with an optional reply
 * the sender is told), declines it (`declined`, with an optional reason) or closes it (`closed`),
 * or the sender withdraws it (`withdrawn`, review 2026-11: the sender's name, contact and text are
 * removed at once). Every state but `open` counts as closed for the retention
 * (TRIAL_INQUIRY_RETENTION_DAYS).
 */
export const TRIAL_INQUIRY_STATUSES = ['open', 'answered', 'declined', 'closed', 'withdrawn'] as const;
/** How the sender wants to be reached: the e-mail of their account, or a phone typed into the form. */
export const TRIAL_CONTACT_METHODS = ['email', 'phone'] as const;
export const TRIAL_MESSAGE_MAX = 1000;
export const TRIAL_PREFERRED_MAX = 200;
/** The school's short reply, or its reason to decline. */
export const TRIAL_REPLY_MAX = 500;
/** DEFAULT M21 (question 3): at most this many inquiries per sender in 24 hours. */
export const TRIAL_DAILY_LIMIT = 5;
/** DEFAULT M21 (question 5): an inquiry is deleted this many days after it closed. */
export const TRIAL_INQUIRY_RETENTION_DAYS = 365;
/**
 * DEFAULT review-2026-11 (docs/plan/questions/review-2026-11-retention.md, question 5): an inquiry
 * nobody answered is closed and scrubbed of the sender's name, contact and message after 90 days.
 */
export const TRIAL_OPEN_INQUIRY_DAYS = 90;
/** The daily counters of a school's stats (counts only: no IP, account, cookie or fingerprint). */
export const SCHOOL_STAT_EVENTS = ['page_view', 'pin_open', 'contact_click', 'trial_inquiry'] as const;
/** DEFAULT M21 (question 7): daily counters older than this many days are deleted. */
export const SCHOOL_STATS_RETENTION_DAYS = 400;
/** The owner sees this many weeks of stats. */
export const SCHOOL_STATS_WEEKS = 12;

// --- Organizations (M01 skeleton; M15 application, review and administration; DEFAULT D12) -------------
export const ORGANIZATION_KINDS = ['federation', 'association', 'school_group'] as const;
/**
 * M15: an application waits for review (`pending`), is approved (`active`) or declined
 * (`rejected`); `suspended` is kept from M01 for moderation. Only an active organization is public
 * (v_public_organization). Approval is not a plan and not a verification of anyone (DEFAULT D04).
 */
export const ORGANIZATION_STATUSES = ['pending', 'active', 'suspended', 'rejected'] as const;
/** The role of a person in an organization (organization_membership): history, never authority (D12). */
export const ORGANIZATION_ROLES = ['leader', 'admin', 'member'] as const;
/** M15: the authority of an account over an organization (organization_admin), apart from membership (D12). */
export const ORGANIZATION_ADMIN_ROLES = ['owner', 'admin'] as const;
/**
 * M15: a link between an organization and a school. The organization asks (`pending`), the school's
 * listing account accepts or refuses; either side ends an accepted link (`ended`). The school and its
 * pin never change with it (DEFAULT D12).
 */
export const ORGANIZATION_SCHOOL_STATUSES = ['pending', 'accepted', 'refused', 'ended'] as const;
/** M15: the most affiliated schools an application may name (an approximate number). */
export const ORGANIZATION_SCHOOLS_ESTIMATE_MAX = 100_000;

// --- Events (milestone M17; docs/adr/0020-events.md) -------------------------------------------
/** M17: what kind of event it is (In scope 1). */
export const EVENT_KINDS = ['seminar', 'camp', 'exam_session', 'other'] as const;
/**
 * M17: an event is shown as soon as it is published (`published`; DEFAULT M17, question 2: no review
 * first), stays shown as cancelled by its organizer (`cancelled`), or was removed by staff with a
 * reason (`removed`: 404 everywhere).
 */
export const EVENT_STATUSES = ['published', 'cancelled', 'removed'] as const;
/** M17: the statuses the public sees (v_public_event). */
export const PUBLIC_EVENT_STATUSES = ['published', 'cancelled'] as const;
/** M17: at most this many instructors from the archive on one event (In scope 1). */
export const EVENT_INSTRUCTORS_MAX = 5;
export const EVENT_TITLE_MAX = 160;
export const EVENT_DESCRIPTION_MAX = 4000;
export const EVENT_VENUE_MAX = 200;
export const EVENT_URL_MAX = 600;
/**
 * Role replay 2026-11-25 (P2-9, ADR 0062): how to join an event. A short price line the organizer
 * writes ("Free", "EUR 25, members EUR 20"), who it is open to, and where to register (an https
 * link or an e-mail address the organizer publishes); each optional.
 */
export const EVENT_PRICE_MAX = 120;
export const EVENT_EMAIL_MAX = 254;
export const EVENT_AUDIENCES = ['all_levels', 'members_only', 'instructors_only'] as const;
/** M17: the longest note the organizer gives with a cancellation, and staff with a removal. */
export const EVENT_REASON_MAX = 1000;
/** M17: an event lasts at most this many days (a camp of two weeks fits). A default with no D number. */
export const EVENT_MAX_DAYS = 31;

// --- Training passport (milestone M19; docs/adr/0022-passport.md) ---------------------------------
/**
 * M19: who sees an entry of the passport. The student decides (In scope 2): `public` shows it on
 * the profile (within the plan, In scope 4), `private` only to the student, the teachers and the
 * organization that wrote it. DEFAULT M19 (question 5): a teacher's entry starts public, a
 * certificate private.
 */
export const PASSPORT_VISIBILITIES = ['private', 'public'] as const;
/**
 * M19: an entry is shown (`active`), was withdrawn by whoever wrote it (`withdrawn`: kept, shown to
 * nobody), or was removed by staff with a reason (`removed`: audited, shown to nobody). Nothing is
 * deleted, a downgrade only hides (DEFAULT D08).
 */
export const PASSPORT_STATUSES = ['active', 'withdrawn', 'removed'] as const;
/**
 * Attendance at an event also has a student's claim (owner decision 2026-11-18, ADR 0046): `pending`
 * until the event's organizer or an instructor approves it (then `active`) or refuses it (`refused`).
 * Neither is ever public: every public read takes `active` rows only.
 */
export const ATTENDANCE_STATUSES = [...PASSPORT_STATUSES, 'pending', 'refused'] as const;
/** M19: a form or skill is being learned, or the teacher approved it. */
export const SKILL_PROGRESSES = ['learning', 'approved'] as const;
/** M19: the kinds of entry of a passport (the API's `kind`). */
export const PASSPORT_ENTRY_KINDS = ['rank', 'exam', 'skill', 'certificate', 'attendance'] as const;
/** M19: the longest rank, awarded rank, form or skill. */
export const PASSPORT_TEXT_MAX = 120;
/** Role replay 2026-11-25 (P2-8, ADR 0072): the most steps of a rank ladder. */
export const RANK_LADDER_MAX = 30;
/** M19: the longest proposed correction and the longest reason of staff. */
export const PASSPORT_NOTE_MAX = 1000;
/** ADR 0094: the longest description of a rank (what it means, where it is recorded). */
export const PASSPORT_RANK_DESCRIPTION_MAX = 500;
/** ADR 0094: the most ranks the archive keeps on one record. */
export const ARCHIVE_RANKS_MAX = 10;
/** M19: the longest title of a certificate. */
export const PASSPORT_TITLE_MAX = 200;
/** DEFAULT M19 (question 4): at most this many certificates kept on one passport (removed ones apart). */
export const PASSPORT_CERTIFICATES_MAX = 20;
/** ADR 0046: at most this many photos of the student's own gallery on one rank (the grading history). */
export const PASSPORT_RANK_PHOTOS_MAX = 3;

// --- Governance (milestone M25; docs/adr/0028-governance.md) ---------------------------------------
/**
 * M25: a digital successor's nomination (specification §15). The owner nominates one of their
 * verified students (`pending`); the nominee accepts (`accepted`) or declines (`declined`); the
 * owner can revoke a pending or accepted nomination (`revoked`). At most one live (pending or
 * accepted) nomination per owner.
 */
export const SUCCESSION_NOMINATION_STATUSES = ['pending', 'accepted', 'declined', 'revoked'] as const;
export const LIVE_NOMINATION_STATUSES = ['pending', 'accepted'] as const;
/**
 * M25: what a succession request rests on: a death the successor reports (with evidence), or more
 * than SUCCESSION_INACTIVITY_DAYS without activity of the owner's account. Either way an
 * administrator decides, with evidence; neither ever changes the owner's life status.
 */
export const SUCCESSION_BASES = ['reported_death', 'inactivity'] as const;
/** M25: a succession request waits for its review (`pending`), is approved, rejected or withdrawn. */
export const SUCCESSION_REQUEST_STATUSES = ['pending', 'approved', 'rejected', 'withdrawn'] as const;
/** Specification §15 (source proposal): a request on inactivity needs more than this many days. */
export const SUCCESSION_INACTIVITY_DAYS = 180;
/** M25: a lineage dispute report waits (`open`), is upheld (arbitration opened) or not upheld. */
export const LINEAGE_REPORT_STATUSES = ['open', 'upheld', 'not_upheld'] as const;
/** M25: the grounds of a lineage dispute report. */
export const LINEAGE_REPORT_GROUNDS = ['never_trained', 'wrong_teacher', 'wrong_dates', 'other'] as const;
/** M25: an appeal waits (`pending`), is upheld (the decision is reopened) or rejected (it stands). */
export const APPEAL_STATUSES = ['pending', 'upheld', 'rejected'] as const;
/** M25: the decisions that can be appealed, once each, by their parties. */
// --- Impersonation reports (docs/adr/0089-impersonation-reports.md) -------------------------------
/**
 * Owner decisions 2026-11-27. `impostor`: the reporter has no profile of their own and asks for the
 * profile; `duplicate`: the reporter's own profile is copied by another account (no proof route:
 * their own verified links are the proof, and the copy is taken down when the case is upheld).
 */
export const IDENTITY_REPORT_TYPES = ['impostor', 'duplicate'] as const;
/** Decision 2: the proof routes of the first build (no ID document in Phase 1). */
export const IDENTITY_ROUTES = ['vouching', 'channel', 'video', 'own_profile'] as const;
/**
 * `open`: filed, waiting for the moderators' check (decision 1); `held`: found plausible, the
 * profile is on hold; then `upheld`, `dismissed`, `unsettled` (cannot be settled) or `closed` (not
 * plausible at the moderators' check, or out of time).
 */
export const IDENTITY_REPORT_STATUSES = ['open', 'held', 'upheld', 'dismissed', 'unsettled', 'closed'] as const;
export const OPEN_IDENTITY_REPORT_STATUSES = ['open', 'held'] as const;
/** Who asked for a vouch or a code: the reporter, or the account the report is about. */
export const IDENTITY_SIDES = ['reporter', 'reported'] as const;
/** Decision 6: one verified teacher, or two verified peers. */
export const IDENTITY_VOUCH_KINDS = ['teacher', 'peer'] as const;
export const IDENTITY_VOUCH_ANSWERS = ['yes', 'no', 'unsure'] as const;
/** The own-channel route: a code e-mailed to an address at the school's domain, or posted on a page. */
export const IDENTITY_CODE_CHANNELS = ['email', 'page'] as const;
export const IDENTITY_TEXT_MAX = 2000;
export const IDENTITY_NOTE_MAX = 500;
export const IDENTITY_TARGET_MAX = 300;
/** Proof must arrive within this many days of the hold, or the case closes as "cannot be settled". */
export const IDENTITY_PROOF_DAYS = 14;
/** A hold lasts at most this many days without a decision; then it lifts and the admins are reminded. */
export const IDENTITY_HOLD_DAYS = 30;
/** Decision 7: a proof video is purged this many days after the decision. */
export const IDENTITY_VIDEO_KEEP_DAYS = 30;
/** After "cannot be settled", the same reporter may report the same profile again after this many days. */
export const IDENTITY_REFILE_DAYS = 30;
/** At most this many impersonation reports per account in 30 days. */
export const IDENTITY_REPORTS_PER_30_DAYS = 3;
/** A voucher's account is at least this many days old. */
export const IDENTITY_VOUCHER_MIN_AGE_DAYS = 30;
/** A code is valid this many days; at most this many wrong tries. */
export const IDENTITY_CODE_DAYS = 14;
export const IDENTITY_CODE_MAX_ATTEMPTS = 5;

export const APPEALABLE_KINDS = ['relationship_dispute', 'lineage_report', 'succession_request', 'record_proposal'] as const;
/** DEFAULT M25 (question 4): an appeal is sent within this many days of the decision. */
export const APPEAL_WINDOW_DAYS = 30;
/** M25: a proposed change of a shared archival record waits, is approved (applied) or rejected. */
export const RECORD_PROPOSAL_STATUSES = ['pending', 'approved', 'rejected'] as const;
/** M25: where a revision of an archival record came from: the archival edit or an approved proposal. */
export const RECORD_REVISION_SOURCES = ['archival_edit', 'proposal'] as const;
/** M25: the longest note, grounds text or reason of the governance forms. */
export const GOVERNANCE_TEXT_MAX = 2000;
/** DEFAULT M25 (question 5): at most this many governance requests of one kind per account in 24 hours. */
export const GOVERNANCE_DAILY_LIMIT = 5;

// --- Entitlements (plan §6.5) ----------------------------------------------------------------------
export const PLAN_CODES = ['free_student', 'premium_student', 'free_sifu', 'pro_sifu', 'federation'] as const;
export const GRANT_SOURCES = ['test_grant', 'complimentary', 'stripe'] as const;
/** What an account calls itself (M08): it picks the free plan (free_student or free_sifu), never a verification (D04). */
export const ACCOUNT_TYPES = ['student', 'sifu'] as const;
/** A request for pilot access to a plan (M08): open until an admin grants that plan or closes it. */
export const PILOT_REQUEST_STATUSES = ['open', 'closed'] as const;

// --- Billing (milestone M22; docs/adr/0025-billing.md) ----------------------------------------------
/**
 * M22: who takes the payments. `test` is the local test provider (the default, and the only one CI
 * uses: a test checkout page inside the app, no real charge); `stripe` is the Stripe adapter with test
 * keys (sk_test_, rk_test_), and `stripe_live` the same adapter with live keys, only while
 * BILLING_LIVE is on (src/server/billing/config.ts; ADR 0106).
 */
export const BILLING_PROVIDERS = ['test', 'stripe', 'stripe_live'] as const;
export const BILLING_INTERVALS = ['month', 'year'] as const;
/**
 * M22: a subscription as the app knows it from the provider's events. `incomplete`: started, not
 * paid; `active`: paid through current_period_end; `past_due`: a renewal failed, access kept for the
 * grace period; `canceled`: ended (terminal: no later event brings it back).
 */
export const BILLING_SUBSCRIPTION_STATUSES = ['incomplete', 'active', 'past_due', 'canceled'] as const;
/** The statuses that give access: at most one such subscription per account or organization. */
export const BILLING_LIVE_STATUSES = ['active', 'past_due'] as const;
/** M22: why a subscription ended: cancelled at the period end, unpaid after the grace, or by the provider. */
export const BILLING_END_REASONS = ['canceled', 'unpaid', 'provider'] as const;
/** M22: a checkout the app started: open until paid (completed) or replaced or past its time (expired). */
export const BILLING_CHECKOUT_STATUSES = ['open', 'completed', 'expired'] as const;
/**
 * M22: what applying a stored provider event did. `pending` until the job ran; `applied`;
 * `stale` (older than the state the app holds, or after the end); `unknown` (no subscription or
 * checkout of this app); `mismatch` (the event names another account's customer or checkout:
 * nothing changes); `ignored` (a type with nothing to apply); `conflict` (the account already has a
 * live subscription).
 */
export const BILLING_EVENT_OUTCOMES = ['pending', 'applied', 'stale', 'unknown', 'mismatch', 'ignored', 'conflict'] as const;
export const BILLING_INVOICE_STATUSES = ['paid', 'failed'] as const;
/**
 * M22: the test cards of the test provider (never a card number in a request or a row): one that
 * succeeds, one that is declined at checkout, and one that succeeds at checkout and fails at renewal.
 */
export const BILLING_TEST_CARDS = ['succeeds', 'declines', 'fails_at_renewal'] as const;
/** M22 (DEFAULT D08; DEFAULT M22 question 5): after a failed renewal, access stays this many days. */
export const BILLING_GRACE_DAYS = 7;

// --- Federation billing and trials (milestone M23; docs/adr/0026-federation-billing.md) -----------
/**
 * M23: a Federation trial of an organization (specification §10.2): `active` while it runs;
 * `converted` when the organization subscribed during it (the paid plan carries on); `ended` when it
 * ran out without a subscription (no charge, nothing deleted); `revoked` when an administrator ended
 * it early.
 */
export const FEDERATION_TRIAL_STATUSES = ['active', 'converted', 'ended', 'revoked'] as const;
/** M23 (specification §10.2): a trial runs six or twelve months; DEFAULT M23 (question 4): twelve. */
export const FEDERATION_TRIAL_MONTHS = [6, 12] as const;
export const FEDERATION_TRIAL_DEFAULT_MONTHS = 12;
/** M23 (specification §10.2): the reminders before a trial ends, in days. */
export const FEDERATION_TRIAL_NOTICE_DAYS = [14, 7] as const;

// --- Accounts (Better Auth, M02; plan §3.2) ----------------------------------------------------------
export const USER_ROLES = ['user', 'moderator', 'archivist', 'admin'] as const;
/** Staff roles: only for an account with two_factor_enabled (CHECK auth_user_staff_needs_2fa). */
export const STAFF_ROLES = ['moderator', 'archivist', 'admin'] as const;

// --- Consents, notifications, e-mail ------------------------------------------------------------------
// The four ticks of the sign-up form (terms, privacy_ack, authenticity_declaration and age_18_plus,
// DEFAULT D10) and the optional publication of the own profile at onboarding (plan §6.2).
/**
 * Tester feedback 2026-12-16 (ADR 0098): who agreed that a living person's record, entered by the
 * archive for someone who will not use the site, is shown publicly. Owner decision 2026-12-21
 * (ADR 0099): `admin`, an administrator's own discretion, recorded with the note that says why.
 */
export const LIVING_CONSENT_GIVERS = ['person', 'family', 'admin'] as const;
export const LIVING_CONSENT_NOTE_MAX = 500;

export const CONSENT_KINDS = [
  'terms',
  'privacy_ack',
  'authenticity_declaration',
  'age_18_plus',
  'publication',
] as const;
export const CONSENT_ACTIONS = ['granted', 'withdrawn'] as const;
export const EMAIL_STATUSES = ['queued', 'sent', 'failed'] as const;
/**
 * M18 (docs/adr/0021-notices.md): the categories of the notification catalog
 * (src/server/templates/catalog.ts). The account chooses e-mail per category; `security` and
 * `account` (the legal notices) cannot be switched off.
 */
export const NOTIFICATION_CATEGORIES = ['security', 'account', 'plan', 'teaching', 'review', 'schools', 'organizations', 'events', 'billing', 'family'] as const;
/**
 * The categories whose e-mail is never switched off: security, the legal notices of the account and
 * (M22, DEFAULT M22 question 6) billing, whose notices say what happens to a payment and to access.
 */
export const LOCKED_NOTIFICATION_CATEGORIES = ['security', 'account', 'billing'] as const;
