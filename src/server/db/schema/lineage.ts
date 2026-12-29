// Lineages and teacher–student relationships (plan §6.2, §6.7). One person is one node; every
// relationship carries its own status, verification path and training periods (DEFAULT D05:
// all active relationships are kept, the display preference is visual only).

import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { authUser } from './auth';
import {
  ACTIVE_RELATIONSHIP_STATUSES,
  DATE_PRECISIONS,
  deletedAt,
  idColumn,
  inList,
  LINK_CERTAINTIES,
  PUBLIC_RELATIONSHIP_STATUSES,
  PUBLIC_SOURCE_MAX,
  PUBLISHABLE_RELATIONSHIP_STATUSES,
  RELATIONSHIP_STATUSES,
  timestamps,
  VERIFICATION_PATHS,
  VISIBILITIES,
} from './common';
import { person, SLUG_PATTERN } from './persons';
import { school } from './schools';

export const lineage = pgTable(
  'lineage',
  {
    id: idColumn(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    // DEFAULT D22: the root may be unknown or disputed, so it can be empty.
    rootPersonId: uuid('root_person_id').references(() => person.id, { onDelete: 'set null' }),
    description: text('description'),
    /**
     * Journey review 2026-11-26 (P1-4, ADR 0078): the lineage the home page drew. Unused since ADR 0107
     * (daily_pick decides, a different lineage each day); kept, because v_public_edge carries it.
     */
    featuredOnHome: boolean('featured_on_home').notNull().default(false),
    /**
     * Journey review P2-10 (ADR 0086): the shared teachers before the branches split, kept once; at
     * most one. A link recorded here is not recorded again in another lineage.
     */
    commonRoots: boolean('common_roots').notNull().default(false),
    ...timestamps(),
    deletedAt: deletedAt(),
  },
  (t) => [
    uniqueIndex('lineage_slug_key').on(t.slug),
    uniqueIndex('lineage_featured_on_home_key').on(t.featuredOnHome).where(sql`${t.featuredOnHome}`),
    uniqueIndex('lineage_common_roots_key').on(t.commonRoots).where(sql`${t.commonRoots}`),
    index('lineage_root_person_id_idx').on(t.rootPersonId),
    check('lineage_slug_format', sql`${t.slug} ~ ${sql.raw(`'${SLUG_PATTERN}'`)}`),
  ],
);

export const teachingRelationship = pgTable(
  'teaching_relationship',
  {
    id: idColumn(),
    teacherPersonId: uuid('teacher_person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'restrict' }),
    studentPersonId: uuid('student_person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'restrict' }),
    lineageId: uuid('lineage_id')
      .notNull()
      .references(() => lineage.id, { onDelete: 'restrict' }),
    status: text('status', { enum: RELATIONSHIP_STATUSES }).notNull(),
    verificationPath: text('verification_path', { enum: VERIFICATION_PATHS }).notNull().default('teacher_approval'),
    // DEFAULT D05: which teacher the explorer draws as the primary line; never hides the others.
    isDisplayPrimary: boolean('is_display_primary').notNull().default(false),
    // DEFAULT D05 (M09): the student's wish, sent with the request, that this teacher be drawn as
    // the primary line. Applied when the teacher approves (is_display_primary is only for links
    // that were verified); visual only, it never hides another teacher.
    prefersDisplayPrimary: boolean('prefers_display_primary').notNull().default(false),
    // DEFAULT D03: private to the people involved and the reviewers until verified.
    visibility: text('visibility', { enum: VISIBILITIES }).notNull().default('involved_only'),
    requestedByUserId: uuid('requested_by_user_id').references(() => authUser.id, { onDelete: 'restrict' }),
    confirmedByUserId: uuid('confirmed_by_user_id').references(() => authUser.id, { onDelete: 'restrict' }),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    statusReason: text('status_reason'),
    // M26 (docs/adr/0034-archive-editor.md): where an archivist found the link they entered in the
    // archive editor (a book, an interview, a certificate), for staff only. Never in a public view.
    sourceNote: text('source_note'),
    // Journey review 2026-11-26 (P1-3, ADR 0077): for a link the archive entered, how sure the
    // record is (documented, a traditional account, disputed by historians), and a short public
    // source line ("According to …"), apart from the staff-only source note. Both public.
    certainty: text('certainty', { enum: LINK_CERTAINTIES }),
    publicSource: text('public_source'),
    // Role replay 2026-11-25 (P2-3, ADR 0060): the student's optional note to the teacher, sent with
    // the request ("We trained together in Varna, 2019"). Private: only the two people and the
    // reviewers see it, like the request itself (DEFAULT D03); never in a public view.
    requestNote: text('request_note'),
    // Role replay 2026-11-25 (P1-3 follow-up, ADR 0073): the request was sent from the teacher's own
    // invite link (/join/<slug>). A hint for the teacher only, never an approval: the link holds no
    // secret. Private like the request (DEFAULT D03).
    viaInviteLink: boolean('via_invite_link').notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    check('teaching_relationship_not_self', sql`${t.teacherPersonId} <> ${t.studentPersonId}`),
    check('teaching_relationship_status_check', inList(t.status.name, RELATIONSHIP_STATUSES)),
    check('teaching_relationship_verification_path_check', inList(t.verificationPath.name, VERIFICATION_PATHS)),
    check('teaching_relationship_visibility_check', inList(t.visibility.name, VISIBILITIES)),
    check('teaching_relationship_certainty_check', sql`${t.certainty} IS NULL OR ${inList(t.certainty.name, LINK_CERTAINTIES)}`),
    check('teaching_relationship_public_source_length', sql`${t.publicSource} IS NULL OR char_length(${t.publicSource}) BETWEEN 1 AND ${sql.raw(String(PUBLIC_SOURCE_MAX))}`),
    check('teaching_relationship_source_note_length', sql`${t.sourceNote} IS NULL OR char_length(${t.sourceNote}) BETWEEN 1 AND 2000`),
    check('teaching_relationship_request_note_length', sql`${t.requestNote} IS NULL OR char_length(${t.requestNote}) BETWEEN 1 AND 280`),
    // DEFAULT D03: only a relationship that was verified can be public; requests never are.
    check(
      'teaching_relationship_public_only_after_verification',
      sql`${t.visibility} = 'involved_only' OR ${inList(t.status.name, PUBLISHABLE_RELATIONSHIP_STATUSES)}`,
    ),
    // One active relationship per (teacher, student, lineage); ended requests may repeat.
    uniqueIndex('teaching_relationship_active_key')
      .on(t.teacherPersonId, t.studentPersonId, t.lineageId)
      .where(inList(t.status.name, ACTIVE_RELATIONSHIP_STATUSES)),
    // DEFAULT D05: at most one display-primary teacher per student among the established
    // (verified or disputed) relationships. A private request never takes that slot, so the
    // flags of a student's public edges cannot hint at a hidden request (plan §4.14, D03).
    uniqueIndex('teaching_relationship_one_display_primary_key')
      .on(t.studentPersonId)
      .where(sql`${t.isDisplayPrimary} AND ${inList(t.status.name, PUBLIC_RELATIONSHIP_STATUSES)}`),
    // Only a relationship that was verified carries the display preference; the verify
    // transition (M09) sets it. revoked keeps the flag it had, as history.
    check(
      'teaching_relationship_display_primary_after_verification',
      sql`NOT ${t.isDisplayPrimary} OR ${inList(t.status.name, PUBLISHABLE_RELATIONSHIP_STATUSES)}`,
    ),
    index('teaching_relationship_lineage_id_idx').on(t.lineageId),
    index('teaching_relationship_requested_by_user_id_idx').on(t.requestedByUserId),
    index('teaching_relationship_confirmed_by_user_id_idx').on(t.confirmedByUserId),
    // The covering indexes (student|teacher) INCLUDE (...) are created in the custom migration
    // drizzle/*_roles_views_audit: Drizzle's index builder has no INCLUDE clause.
  ],
);

/** One or more training periods per relationship; coarse dates are stored as the first day. */
export const trainingPeriod = pgTable(
  'training_period',
  {
    id: idColumn(),
    relationshipId: uuid('relationship_id')
      .notNull()
      .references(() => teachingRelationship.id, { onDelete: 'cascade' }),
    startsOn: date('starts_on'),
    endsOn: date('ends_on'),
    precision: text('precision', { enum: DATE_PRECISIONS }).notNull().default('unknown'),
    ongoing: boolean('ongoing').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    // M09: where the training took place, when the student names a school (optional).
    schoolId: uuid('school_id').references(() => school.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (t) => [
    index('training_period_relationship_id_idx').on(t.relationshipId),
    index('training_period_school_id_idx').on(t.schoolId),
    check('training_period_precision_check', inList(t.precision.name, DATE_PRECISIONS)),
    check('training_period_ongoing_has_no_end', sql`NOT ${t.ongoing} OR ${t.endsOn} IS NULL`),
    check(
      'training_period_end_after_start',
      sql`${t.endsOn} IS NULL OR ${t.startsOn} IS NULL OR ${t.endsOn} >= ${t.startsOn}`,
    ),
    check(
      'training_period_unknown_has_no_dates',
      sql`${t.precision} <> 'unknown' OR (${t.startsOn} IS NULL AND ${t.endsOn} IS NULL)`,
    ),
  ],
);

/**
 * Owner decision 2026-12-12 (docs/adr/0095-part-links.md): a part of the system one person taught
 * another (the long pole, the butterfly knives), apart from the lineage. It is never an edge of the
 * lineage graph: the tree, v_public_edge, the ancestor paths, the counts and the cycle check read
 * teaching_relationship only, so two masters can each have taught the other (Wing Chun one way, the
 * pole the other) without a cycle. Entered by the archive's staff for records kept by the platform,
 * on a source like a link; ended with a reason, never deleted. Public on both profiles while both
 * people are public.
 */
export const partTeaching = pgTable(
  'part_teaching',
  {
    id: idColumn(),
    teacherPersonId: uuid('teacher_person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'restrict' }),
    studentPersonId: uuid('student_person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'restrict' }),
    /** What was taught, in English: "Long pole", "Butterfly knives". */
    part: text('part').notNull(),
    fromYear: integer('from_year'),
    toYear: integer('to_year'),
    certainty: text('certainty', { enum: LINK_CERTAINTIES }).notNull().default('documented'),
    publicSource: text('public_source'),
    /** Where the archive found it; staff only, never public. */
    sourceNote: text('source_note').notNull(),
    createdByUserId: uuid('created_by_user_id').references(() => authUser.id, { onDelete: 'restrict' }),
    /** The key of the form that added it: a second post with it finds this row and adds nothing. */
    idempotencyKey: text('idempotency_key'),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endedByUserId: uuid('ended_by_user_id').references(() => authUser.id, { onDelete: 'restrict' }),
    endReason: text('end_reason'),
    ...timestamps(),
  },
  (t) => [
    check('part_teaching_not_self', sql`${t.teacherPersonId} <> ${t.studentPersonId}`),
    check('part_teaching_part_length', sql`char_length(${t.part}) BETWEEN 1 AND 80`),
    check('part_teaching_certainty_check', inList(t.certainty.name, LINK_CERTAINTIES)),
    check('part_teaching_public_source_length', sql`${t.publicSource} IS NULL OR char_length(${t.publicSource}) BETWEEN 1 AND ${sql.raw(String(PUBLIC_SOURCE_MAX))}`),
    check('part_teaching_source_note_length', sql`char_length(${t.sourceNote}) BETWEEN 1 AND 2000`),
    check('part_teaching_end_reason_length', sql`${t.endReason} IS NULL OR char_length(${t.endReason}) BETWEEN 1 AND 2000`),
    check('part_teaching_years', sql`${t.toYear} IS NULL OR (${t.fromYear} IS NOT NULL AND ${t.toYear} >= ${t.fromYear})`),
    check('part_teaching_ended', sql`(${t.endedAt} IS NULL) = (${t.endReason} IS NULL)`),
    check('part_teaching_idempotency_key_format', sql`${t.idempotencyKey} IS NULL OR ${t.idempotencyKey} ~ '^[A-Za-z0-9_-]{8,64}$'`),
    // One active row per teacher, student and part (in any letter case); ended rows may repeat.
    uniqueIndex('part_teaching_active_key')
      .on(t.teacherPersonId, t.studentPersonId, sql`lower(${t.part})`)
      .where(sql`${t.endedAt} IS NULL`),
    uniqueIndex('part_teaching_idempotency_key')
      .on(t.createdByUserId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
    index('part_teaching_student_person_id_idx').on(t.studentPersonId),
    index('part_teaching_created_by_user_id_idx').on(t.createdByUserId),
    index('part_teaching_ended_by_user_id_idx').on(t.endedByUserId),
  ],
);

/**
 * The full status history of every relationship. Append-only: app_rw has SELECT and INSERT, and
 * the foreign key is RESTRICT, so deleting a relationship cannot remove its history through a
 * cascade (referential actions run with the table owner's rights). Relationships are never
 * deleted; they end (plan §6.7).
 */
export const relationshipEvent = pgTable(
  'relationship_event',
  {
    id: idColumn(),
    relationshipId: uuid('relationship_id')
      .notNull()
      .references(() => teachingRelationship.id, { onDelete: 'restrict' }),
    fromStatus: text('from_status', { enum: RELATIONSHIP_STATUSES }),
    toStatus: text('to_status', { enum: RELATIONSHIP_STATUSES }).notNull(),
    actorUserId: uuid('actor_user_id').references(() => authUser.id, { onDelete: 'restrict' }),
    actorRole: text('actor_role'),
    reason: text('reason'),
    // M09 (plan §5.6): the idempotency key the client sent with the change. A second call with the
    // same key from the same account finds this event and changes nothing (a double click).
    idempotencyKey: text('idempotency_key'),
    ...timestamps(),
  },
  (t) => [
    index('relationship_event_relationship_id_idx').on(t.relationshipId, t.createdAt),
    index('relationship_event_actor_user_id_idx').on(t.actorUserId),
    uniqueIndex('relationship_event_idempotency_key')
      .on(t.actorUserId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
    check('relationship_event_idempotency_key_format', sql`${t.idempotencyKey} IS NULL OR ${t.idempotencyKey} ~ '^[A-Za-z0-9_-]{8,64}$'`),
    check(
      'relationship_event_from_status_check',
      sql`${t.fromStatus} IS NULL OR ${inList(t.fromStatus.name, RELATIONSHIP_STATUSES)}`,
    ),
    check('relationship_event_to_status_check', inList(t.toStatus.name, RELATIONSHIP_STATUSES)),
  ],
);

/**
 * Which lineages a person belongs to, materialised from v_public_edge only (plan §6.2: counters
 * must never reveal private requests). Filled by a pg-boss job from M11; empty in M01.
 */
export const lineageMembership = pgTable(
  'lineage_membership',
  {
    lineageId: uuid('lineage_id')
      .notNull()
      .references(() => lineage.id, { onDelete: 'cascade' }),
    personId: uuid('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    // Generations below the lineage root along public edges, when connected.
    depth: integer('depth'),
    computedAt: timestamp('computed_at', { withTimezone: true }).notNull().defaultNow(),
    ...timestamps(),
  },
  (t) => [
    primaryKey({ name: 'lineage_membership_pkey', columns: [t.lineageId, t.personId] }),
    index('lineage_membership_person_id_idx').on(t.personId),
    check('lineage_membership_depth_check', sql`${t.depth} IS NULL OR ${t.depth} >= 0`),
  ],
);

/**
 * Tester feedback 2026-12-16 (ADR 0098): a person the sources show practised Wing Chun whose
 * teacher is not recorded anywhere. One row per person: the lineage they are known in (optional;
 * set to NULL when the lineage goes), the source (required, staff only) and an optional public
 * source line. Not an edge: the tree reads it only to stand the person at the top of that
 * lineage's column, with their own students below them as usual. Removed when a teacher is linked.
 */
export const unknownTeacher = pgTable(
  'unknown_teacher',
  {
    personId: uuid('person_id')
      .primaryKey()
      .references(() => person.id, { onDelete: 'cascade' }),
    lineageId: uuid('lineage_id').references(() => lineage.id, { onDelete: 'set null' }),
    sourceNote: text('staff_source').notNull(),
    publicSource: text('public_source'),
    createdByUserId: uuid('created_by_user_id').references(() => authUser.id, { onDelete: 'restrict' }),
    ...timestamps(),
  },
  (t) => [
    index('unknown_teacher_lineage_id_idx').on(t.lineageId),
    index('unknown_teacher_created_by_user_id_idx').on(t.createdByUserId),
    check('unknown_teacher_staff_source_length', sql`char_length(${t.sourceNote}) BETWEEN 1 AND 2000`),
    check('unknown_teacher_public_source_length', sql`${t.publicSource} IS NULL OR char_length(${t.publicSource}) BETWEEN 1 AND ${sql.raw(String(PUBLIC_SOURCE_MAX))}`),
  ],
);
