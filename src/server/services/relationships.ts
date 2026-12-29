// Teacher requests and independent approvals (milestone M09; plan §5.6, §6.3, §6.7). A student
// names a teacher and the training periods; only that teacher approves or declines, each request on
// its own (one student can have several teachers, each verified independently).
//
//   request   (student)  → pending_teacher, involved_only (DEFAULT D03)
//   approve   (teacher)  pending_teacher → verified, public; each person public only where
//             publication.ts allows it (review 2026-11-14: a granted publication consent, a known life
//             status), so a link whose end is private stays verified and private
//   reject    (teacher)  pending_teacher → rejected, with a neutral reason
//   resubmit  (student)  rejected → pending_teacher, with corrected periods or lineage
//   withdraw  (student)  pending_teacher | rejected | under_review → withdrawn (M10a: an open
//             historical claim is closed with it)
//   end       (student or teacher)  verified: the training ended; the link stays, historical
//
// DEFAULT (milestone stop-and-ask): the student proposes and the teacher approves or declines with
// a reason; the teacher never edits the periods. A declined request is corrected and sent again by
// the student (docs/adr/0011-teacher-requests.md).
//
// M10a: a historical or deceased teacher is confirmed by the review committee instead
// (verification_path committee_review, historical.ts and review.ts): the request is under_review
// with a review_case of kind historical_claim, and the verify decision writes through markVerified,
// the same writes as an approval.
//
// Every transition writes a relationship_event and an audit_log row in its own transaction, with the
// notification rows and the queued e-mails, so all of it commits or none does. Every mutation takes
// an idempotency key (plan §5.6): the same key from the same account replays the stored outcome and
// changes nothing (a double click, a retried request). New and corrected requests are limited per
// account and per teacher in a 24-hour window, and a teacher gets at most one new-request e-mail a
// day from one student (checkRequestWindow, tellTeacher; docs/adr/0011-teacher-requests.md).
//
// Approval order (plan §6.3), in one READ COMMITTED transaction:
//   1. pg_advisory_xact_lock(hashtext('teaching_relationship.verify')): one approval at a time;
//   2. requireEntitlement through withQuota (DEFAULT D06: Free Sifu approves up to 5 students);
//   3. the cycle check on teaching_relationship over verified and in_arbitration, whatever their
//      visibility (never v_public_edge: a hidden edge still closes a cycle);
//   4. the duplicate and self checks; then the writes.
// After the commit the public cache of both people, their neighbours, every teacher above them and
// the explorer's start list is dropped at once (revalidateTag with expire 0), and a lineage.recompute
// job recomputes lineage_membership and drops only that data's cache from the worker
// (lineage-membership:<id>, POST /api/internal/revalidate).
//
// Who may do what (the authorization matrix, relationships.int.test.ts):
//   - a person not involved and not a reviewer: 404, the same answer as for no such request (plan §6.4);
//   - reviewers (staff whose session proved the second factor) read every request, act on none (403);
//   - the student cannot answer their own request (403), the teacher cannot withdraw or resubmit it (403).
// Logs and audit rows carry ids and codes, never a name (plan §6.4).

import { allowanceSentence } from '@/lib/allowance-text';
import { REMINDER_INTERVAL_DAYS } from '@/lib/request-reminders';
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import * as z from 'zod';

import { atPrecision, coarser, EARLIEST_TRAINING_YEAR, formatPartialDate, type PartialDate, parsePartialDate, todayUtc, toPrefix } from '../../lib/partial-date';
import { writeAudit } from '../audit';
import { appUrl } from '../auth/env';
import { hasStaff2FA, requireUser } from '../auth/guards';
import type { Principal } from '../auth/principal';
import { invalidatePublic } from '../cache';
import { getDb } from '../db';
import { uuidv7 } from '../db/ids';
import {
  authUser,
  invitation,
  lineage,
  notification,
  person,
  personClaim,
  personName,
  place,
  relationshipEvent,
  reviewCase,
  reviewEvent,
  reviewNote,
  school,
  teachingRelationship,
  trainingPeriod,
} from '../db/schema';
import { EVIDENCE_MAX_FILES_PER_CASE, OPEN_REVIEW_CASE_STATUSES, PUBLIC_RELATIONSHIP_STATUSES, type RELATIONSHIP_STATUSES } from '../db/schema/common';
import { effectivePlan, type Executor } from '../entitlements/access';
import { withQuota } from '../entitlements/quota';
import { enqueue, type Transaction } from '../jobs/outbox';
import { QUEUE } from '../jobs/queues';
import type { NameData } from '../templates/email/types';
import { REJECTION_REASON_CODES, type RejectionReason, rejectionReasonText, isRejectionReason } from '../templates/relationships';
import { CLAIM_REFUSED_TEXT, CLAIM_STATUS_LABELS, type ReviewCaseStatus } from '../templates/review';
import { refuseWhileHeld } from './identity-hold';
import type { RequestMeta } from './context';
import { approvalOffer, peopleRefs, type PersonRef, type UpgradeOffer, waitingRequests } from './dashboard';
import { markRequestRead } from './notifications';
import { notify } from './notify';
import { type EvidenceFileView, fileView, filesOfCases, filesOfRelationships } from './evidence';
import { pgErrorOf, ServiceError } from './errors';
import { planSummary } from './plans';
import { neighbourTags } from './profile';
import { tellLimitReached } from './limit-notices';
import { bothPublic, publishPeople } from './publication';

export type RelationshipStatus = (typeof RELATIONSHIP_STATUSES)[number];
export type RelationshipRole = 'student' | 'teacher' | 'reviewer';
type Precision = 'year' | 'month' | 'day' | 'unknown';

/** The global lock of every approval (plan §6.3); hashtext() gives an int4 key, apart from withQuota's 64-bit keys. */
export const VERIFY_LOCK = 'teaching_relationship.verify';
/** The int4 namespace of the per-student request lock: pg_advisory_xact_lock(REQUEST_LOCK_SPACE, hashtext(student)). */
const REQUEST_LOCK_SPACE = 9;
/** At most this many requests of one student wait for an answer at once (a limit against floods). */
export const MAX_PENDING_REQUESTS = 20;
/**
 * The request window (M09 review, code-2 and security-2): every request and every corrected request
 * notifies the teacher, and a withdrawal frees its pending slot at once, so the pending cap alone
 * does not stop a request → withdraw loop. At most REQUESTS_PER_WINDOW requests of one account in
 * REQUEST_WINDOW_HOURS, and REQUESTS_TO_ONE_TEACHER_PER_WINDOW to one teacher, counted from the
 * account's relationship_event rows of its own requests (new and corrected requests; M10a: and
 * historical claims, never a reviewer's queue work) under the student's request lock; 429 after
 * that. A default with no D number (docs/adr/0011-teacher-requests.md).
 */
export const REQUEST_WINDOW_HOURS = 24;
export const REQUESTS_PER_WINDOW = 10;
export const REQUESTS_TO_ONE_TEACHER_PER_WINDOW = 3;
export const REQUEST_LIMIT_MESSAGE = 'You have sent many teacher requests today. You can send more tomorrow.';
export const TEACHER_REQUEST_LIMIT_MESSAGE = 'You have sent this teacher several requests today. You can send another one tomorrow.';
export const MAX_PERIODS = 5;
/** A bound on the teachers above one person the cycle check walks: it only stops bad data. */
const CYCLE_WALK_CAP = 10_000;

// --- Input -------------------------------------------------------------------------------------

export const idempotencyKey = z
  .string({ error: 'Send a request key.' })
  .regex(/^[A-Za-z0-9_-]{8,64}$/, { error: 'Send a request key of 8 to 64 letters, digits, - or _.' });

/** A date as remembered: "YYYY", "YYYY-MM" or "YYYY-MM-DD"; empty or null when not given. */
const partialDate = z
  .string()
  .trim()
  .max(10, { error: 'Write the year, the year and month, or the full date.' })
  .nullish()
  .transform((v) => (v ? v : null));

export const periodInput = z.object({
  from: partialDate,
  to: partialDate,
  ongoing: z.boolean().default(false),
  schoolId: z.uuid({ error: 'Choose a school from the list.' }).nullish(),
});
export type PeriodInput = z.input<typeof periodInput>;

export const periods = z
  .array(periodInput, { error: 'Add at least one training period.' })
  .min(1, { error: 'Add at least one training period.' })
  .max(MAX_PERIODS, { error: `Add at most ${MAX_PERIODS} training periods.` });

export const REQUEST_NOTE_MAX = 280;
/** Role replay 2026-11-25 (P2-3, ADR 0060): an optional note to the teacher; blank means none. */
const requestNote = z
  .string()
  .trim()
  .max(REQUEST_NOTE_MAX, { error: `Keep the note to ${REQUEST_NOTE_MAX} characters.` })
  .nullish();
const noteOf = (note: string | null | undefined): string | null => (note ? note : null);

export const requestInput = z.object({
  teacherId: z.uuid({ error: 'Choose your teacher from the search.' }),
  /** Optional: when left out, the lineage of the teacher's own primary line (see lineageFor). */
  lineageId: z.uuid({ error: 'Choose a lineage from the list.' }).nullish(),
  periods,
  /** DEFAULT D05: the student's wish that this teacher be drawn as the primary line; visual only. */
  displayPrimary: z.boolean().default(false),
  note: requestNote,
  /** ADR 0073: the student came from the teacher's own invite link (/join/<slug>); a hint, never an approval. */
  viaInviteLink: z.boolean().default(false),
  idempotencyKey,
});
export type RequestInput = z.input<typeof requestInput>;

export const resubmitInput = z.object({
  relationshipId: z.uuid({ error: 'Choose a request.' }),
  /** Left out: the request keeps its lineage; null: the teacher's own, as for a request (lineageFor). */
  lineageId: z.uuid({ error: 'Choose a lineage from the list.' }).nullish(),
  periods,
  displayPrimary: z.boolean().default(false),
  /** Left out: the request keeps its note; empty or null: the note is removed. */
  note: requestNote,
  idempotencyKey,
});

export const relationshipActionInput = z.object({
  relationshipId: z.uuid({ error: 'Choose a request.' }),
  idempotencyKey,
});

export const rejectInput = relationshipActionInput.extend({
  reason: z.enum(REJECTION_REASON_CODES as [RejectionReason, ...RejectionReason[]], { error: 'Choose a reason.' }),
});

export const endInput = relationshipActionInput.extend({
  /** When the training ended: "YYYY", "YYYY-MM" or "YYYY-MM-DD". */
  endedOn: z.string({ error: 'Give the year the training ended.' }).trim().min(1, { error: 'Give the year the training ended.' }).max(10),
});

export const relationshipIdInput = z.object({ id: z.uuid({ error: 'No such request.' }) });

// --- Views -------------------------------------------------------------------------------------

export interface RelationshipPeriodView {
  /** ISO prefix by precision ("1985", "1992-02", "1992-02-03"), null when not recorded. */
  from: string | null;
  to: string | null;
  ongoing: boolean;
  precision: Precision;
  school: { id: string; name: string } | null;
}

export interface RelationshipView {
  id: string;
  status: RelationshipStatus;
  statusLabel: string;
  /** The viewer's side of the relationship. */
  viewerRole: RelationshipRole;
  teacher: PersonRef;
  student: PersonRef;
  lineage: { id: string; slug: string; name: string };
  periods: RelationshipPeriodView[];
  /** "April 2019": the earliest recorded start, or null. */
  trainingStart: string | null;
  /** Every period has ended: the link stays, as historical. */
  historical: boolean;
  visibility: 'public' | 'involved_only';
  /**
   * Review 2026-11-14 (DEFAULT D03): the link is shown on the public pages now: it is verified and
   * both people are public. A verified link whose end is private stays verified, and stays on the
   * dashboards of the people involved; it is public once both have chosen "Show my profile
   * publicly" (and, for a historical teacher, once the reviewers have established that they died).
   */
  shown: boolean;
  prefersDisplayPrimary: boolean;
  isDisplayPrimary: boolean;
  /** The neutral reason of a declined request. */
  rejection: { reason: RejectionReason; text: string } | null;
  createdAt: string;
  updatedAt: string;
  confirmedAt: string | null;
  /** What the viewer may do now. */
  can: { approve: boolean; reject: boolean; withdraw: boolean; resubmit: boolean; end: boolean };
  /**
   * Role replay 2026-11-25 (P2-1, ADR 0060): how many whole days a request has waited for its
   * teacher since it was (last) sent; null once it is not waiting for the teacher.
   */
  waitingDays: number | null;
  /**
   * P2-1: for the student of a request that waits for its teacher: whether a reminder can be sent
   * now, and from when the next one can (14 days after sending, then 14 days after each reminder).
   */
  reminder: { now: boolean; from: string } | null;
  /**
   * P2-2: for the teacher or the student of a confirmed link that is not shown publicly yet: whose
   * profile is still private. `you` offers "Show my profile publicly"; `them` (only when the other
   * person has an account and can choose) says the link waits for them. Null otherwise.
   */
  privateSide: { you: boolean; them: boolean } | null;
  /** P2-3: the student's optional note to the teacher, for the two of them and the reviewers. */
  note: string | null;
  /** ADR 0073: sent from the teacher's own invite link; shown to the teacher (and reviewers) only. */
  viaInviteLink: boolean;
  /** M10a: teacher_approval (the teacher answers) or committee_review (the review queue decides). */
  verificationPath: 'teacher_approval' | 'committee_review';
  /** M10a: the historical claim of a committee_review relationship, for its student and teacher; null otherwise. */
  review: RelationshipReview | null;
  /**
   * M10b: the teacher's record is unclaimed (a living teacher the student invited, who has not
   * joined yet). Only the student and reviewers see it labelled ("Unclaimed record").
   */
  unclaimedRecord: boolean;
  /** M10b: for the student of an awaiting_claim relationship, the newest invitation and the claim. */
  invitation: RelationshipInvitation | null;
  /** M10b (DEFAULT D04/D13): approved by a teacher whose instructor evidence is not verified. */
  approvedByUnverifiedInstructor: boolean;
  /**
   * M10b: the files the student sent with an invitation (linked to the relationship itself). Each
   * opens for its uploader and, once the record is theirs, for the teacher (evidence.ts
   * accessOfFiles); never for the invitee before the claim is approved, who is no party yet.
   */
  evidence: EvidenceFileView[];
}

/** M10b: where an invitation of a teacher who has no account stands, as its student reads it. */
export interface RelationshipInvitation {
  /** none: no e-mail sent yet; sent: waiting; expired; claimed: the teacher joined, the claim is reviewed; refused: the claim was refused. */
  state: 'none' | 'sent' | 'expired' | 'claimed' | 'refused';
  expiresAt: string | null;
  /** The student may send an invitation (again): no claim is waiting. */
  canSend: boolean;
}

/** M10a: what the student (and the teacher) of a historical claim see of its review case. */
export interface RelationshipReview {
  caseId: string;
  status: ReviewCaseStatus;
  statusLabel: string;
  /** The notes the parties may read, oldest first: the claimant's own note and the reviewers' questions. */
  messages: { fromClaimant: boolean; body: string; createdAt: string }[];
  /** A refused claim: the neutral text, then the reviewers' reason. */
  decision: { text: string; reason: string | null } | null;
  /** The evidence of the claim; `href` only for a file this viewer uploaded (or the teacher's own request). */
  files: EvidenceFileView[];
  /** The claimant may add another file: the case waits for a decision and has room (DEFAULT D25). */
  canAddFiles: boolean;
}

export interface RelationshipResult {
  relationship: RelationshipView;
  /** True when the idempotency key had been used already: nothing changed. */
  replayed: boolean;
}

export interface Viewer {
  userId: string;
  personId: string | null;
  /** Staff whose session proved the second factor: reviewers (plan §3.2, DEFAULT D03). */
  reviewer: boolean;
}

export interface RelRow {
  id: string;
  teacherPersonId: string;
  studentPersonId: string;
  lineageId: string;
  lineageSlug: string;
  lineageName: string;
  status: RelationshipStatus;
  /** M10a: teacher_approval (M09) or committee_review (a historical teacher, the review queue). */
  verificationPath: 'teacher_approval' | 'committee_review';
  visibility: 'public' | 'involved_only';
  isDisplayPrimary: boolean;
  prefersDisplayPrimary: boolean;
  statusReason: string | null;
  requestNote: string | null;
  viaInviteLink: boolean;
  requestedByUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
  confirmedAt: Date | null;
}

const relColumns = {
  id: teachingRelationship.id,
  teacherPersonId: teachingRelationship.teacherPersonId,
  studentPersonId: teachingRelationship.studentPersonId,
  lineageId: teachingRelationship.lineageId,
  lineageSlug: lineage.slug,
  lineageName: lineage.name,
  status: teachingRelationship.status,
  verificationPath: teachingRelationship.verificationPath,
  visibility: teachingRelationship.visibility,
  isDisplayPrimary: teachingRelationship.isDisplayPrimary,
  prefersDisplayPrimary: teachingRelationship.prefersDisplayPrimary,
  statusReason: teachingRelationship.statusReason,
  requestNote: teachingRelationship.requestNote,
  viaInviteLink: teachingRelationship.viaInviteLink,
  requestedByUserId: teachingRelationship.requestedByUserId,
  createdAt: teachingRelationship.createdAt,
  updatedAt: teachingRelationship.updatedAt,
  confirmedAt: teachingRelationship.confirmedAt,
};

const STATUS_LABELS: Record<RelationshipStatus, string> = {
  pending_teacher: 'Waiting for the teacher',
  awaiting_claim: 'Waiting for the teacher to join',
  under_review: 'Under review',
  verified: 'Verified',
  rejected: 'Not confirmed',
  withdrawn: 'Withdrawn',
  in_arbitration: 'In arbitration',
  revoked: 'Revoked',
};

function roleOf(row: Pick<RelRow, 'teacherPersonId' | 'studentPersonId'>, viewer: Viewer): RelationshipRole | null {
  if (viewer.personId !== null && row.teacherPersonId === viewer.personId) return 'teacher';
  if (viewer.personId !== null && row.studentPersonId === viewer.personId) return 'student';
  return viewer.reviewer ? 'reviewer' : null;
}

function prefix(date: string | null, precision: Precision): string | null {
  if (!date || precision === 'unknown') return null;
  return toPrefix(date, precision);
}

async function periodsOf(db: Executor, ids: string[]): Promise<Map<string, RelationshipPeriodView[]>> {
  const out = new Map<string, RelationshipPeriodView[]>();
  if (ids.length === 0) return out;
  const rows = await db
    .select({
      relationshipId: trainingPeriod.relationshipId,
      startsOn: trainingPeriod.startsOn,
      endsOn: trainingPeriod.endsOn,
      precision: trainingPeriod.precision,
      ongoing: trainingPeriod.ongoing,
      schoolId: school.id,
      schoolName: school.name,
    })
    .from(trainingPeriod)
    // Only a school that is still listed is named; never its point (plan §6.4).
    .leftJoin(school, and(eq(school.id, trainingPeriod.schoolId), isNull(school.deletedAt)))
    .where(inArray(trainingPeriod.relationshipId, ids))
    .orderBy(asc(trainingPeriod.sortOrder), sql`${trainingPeriod.startsOn} NULLS FIRST`, asc(trainingPeriod.id));
  for (const r of rows) {
    const list = out.get(r.relationshipId) ?? [];
    list.push({
      from: prefix(r.startsOn, r.precision),
      to: prefix(r.endsOn, r.precision),
      ongoing: r.ongoing,
      precision: r.precision,
      school: r.schoolId && r.schoolName ? { id: r.schoolId, name: r.schoolName } : null,
    });
    out.set(r.relationshipId, list);
  }
  return out;
}

const isHistorical = (periods: readonly RelationshipPeriodView[]) =>
  periods.length > 0 && periods.every((p) => !p.ongoing) && periods.some((p) => p.to !== null);

const hasOngoing = (periods: readonly RelationshipPeriodView[]) => periods.length === 0 || periods.some((p) => p.ongoing);

function earliestStart(periods: readonly RelationshipPeriodView[]): string | null {
  const starts = periods.map((p) => p.from).filter((f): f is string => f !== null);
  if (starts.length === 0) return null;
  // Prefixes of one calendar compare as text once padded to a day.
  const first = starts.reduce((a, b) => (`${a}-01-01`.slice(0, 10) <= `${b}-01-01`.slice(0, 10) ? a : b));
  return formatPartialDate(first);
}

/**
 * M10a: the latest historical claim of each committee_review relationship the viewer is a party to
 * (student or teacher), with its public notes and its files. Reviewers read the case in
 * /admin/review instead, so they get none here. Internal notes are never read here.
 */
async function reviewsOf(db: Executor, visible: { row: RelRow; role: RelationshipRole }[], viewer: Viewer): Promise<Map<string, RelationshipReview>> {
  const out = new Map<string, RelationshipReview>();
  const party = visible.filter((v) => v.row.verificationPath === 'committee_review' && v.role !== 'reviewer');
  if (party.length === 0) return out;
  const cases = await db
    .selectDistinctOn([reviewCase.relationshipId], {
      id: reviewCase.id,
      relationshipId: reviewCase.relationshipId,
      status: reviewCase.status,
      openedBy: reviewCase.openedByUserId,
      resolution: reviewCase.resolution,
      resolutionReason: reviewCase.resolutionReason,
    })
    .from(reviewCase)
    .where(and(inArray(reviewCase.relationshipId, party.map((v) => v.row.id)), eq(reviewCase.kind, 'historical_claim')))
    .orderBy(reviewCase.relationshipId, desc(reviewCase.createdAt), desc(reviewCase.id));
  if (cases.length === 0) return out;
  const caseIds = cases.map((c) => c.id);
  const notes = await db
    .select({ caseId: reviewNote.reviewCaseId, author: reviewNote.authorUserId, body: reviewNote.body, createdAt: reviewNote.createdAt })
    .from(reviewNote)
    .where(and(inArray(reviewNote.reviewCaseId, caseIds), eq(reviewNote.isInternal, false)))
    .orderBy(asc(reviewNote.createdAt), asc(reviewNote.id));
  const files = await filesOfCases(db, caseIds);
  const roleOfRow = new Map(party.map((v) => [v.row.id, v.role]));
  for (const c of cases) {
    if (!c.relationshipId) continue;
    const role = roleOfRow.get(c.relationshipId);
    const own = files.get(c.id) ?? [];
    const open = (OPEN_REVIEW_CASE_STATUSES as readonly string[]).includes(c.status);
    out.set(c.relationshipId, {
      caseId: c.id,
      status: c.status,
      statusLabel: CLAIM_STATUS_LABELS[c.status],
      messages: notes
        .filter((n) => n.caseId === c.id)
        .map((n) => ({ fromClaimant: n.author !== null && n.author === c.openedBy, body: n.body, createdAt: n.createdAt.toISOString() })),
      decision: c.resolution === 'rejected' ? { text: CLAIM_REFUSED_TEXT, reason: c.resolutionReason } : null,
      // The same rule as the download (evidence.ts accessOf): the uploader, and the teacher of their own request.
      files: own.map((f) => fileView(f, role === 'teacher' || f.uploadedByUserId === viewer.userId)),
      canAddFiles: role === 'student' && c.openedBy === viewer.userId && open && own.length < EVIDENCE_MAX_FILES_PER_CASE,
    });
  }
  return out;
}

/**
 * M10b: what the views add about invitations and instructors, in one query per batch: whether the
 * teacher's record is unclaimed, the newest invitation and profile claim of an awaiting_claim
 * relationship (for its student), and whether a verified link was approved by a teacher whose
 * instructor evidence is not verified (the same rule as v_public_edge, DEFAULT D04/D13).
 */
type InviteFacts = {
  id: string;
  unclaimed: boolean;
  invitation_status: string | null;
  expires_at: Date | string | null;
  claim_status: string | null;
  claim_resolution: string | null;
  unverified: boolean;
  shown: boolean;
  teacher_public: boolean;
  student_public: boolean;
  teacher_claimed: boolean;
  student_claimed: boolean;
};

async function inviteFactsOf(db: Executor, visible: { row: RelRow; role: RelationshipRole }[]): Promise<Map<string, InviteFacts>> {
  const ids = visible.map((v) => v.row.id);
  const result = await db.execute<InviteFacts>(sql`
SELECT tr.id::text AS id,
       (t.stewardship = 'unclaimed') AS unclaimed,
       i.status AS invitation_status, i.expires_at,
       c.status AS claim_status, c.resolution AS claim_resolution,
       (tr.verification_path = 'teacher_approval' AND tr.status IN ('verified', 'in_arbitration')
         AND tr.confirmed_by_user_id IS NOT NULL AND tr.confirmed_by_user_id = t.claimed_by_user_id
         AND NOT EXISTS (SELECT 1 FROM review_case v WHERE v.person_id = t.id AND v.kind = 'instructor_verification'
                          AND v.status = 'resolved' AND v.resolution = 'approved'
                          AND (v.opened_by_user_id IS NULL OR v.opened_by_user_id = t.claimed_by_user_id))) AS unverified,
       (tr.status IN ('verified', 'in_arbitration') AND tr.visibility = 'public'
         AND t.visibility = 'public' AND t.deleted_at IS NULL AND s.visibility = 'public' AND s.deleted_at IS NULL) AS shown,
       (t.visibility = 'public') AS teacher_public, (s.visibility = 'public') AS student_public,
       (t.claimed_by_user_id IS NOT NULL) AS teacher_claimed, (s.claimed_by_user_id IS NOT NULL) AS student_claimed
  FROM teaching_relationship tr
  JOIN person t ON t.id = tr.teacher_person_id
  JOIN person s ON s.id = tr.student_person_id
  LEFT JOIN LATERAL (SELECT status, expires_at FROM invitation WHERE relationship_id = tr.id ORDER BY created_at DESC, id DESC LIMIT 1) i ON tr.status = 'awaiting_claim'
  LEFT JOIN LATERAL (SELECT status, resolution FROM review_case WHERE relationship_id = tr.id AND kind = 'person_claim' ORDER BY created_at DESC, id DESC LIMIT 1) c ON tr.status = 'awaiting_claim'
 WHERE tr.id = ANY(${`{${ids.join(',')}}`}::uuid[])`);
  return new Map(result.rows.map((r) => [r.id, r]));
}

function invitationOf(facts: InviteFacts): RelationshipInvitation {
  const claimOpen = facts.claim_status !== null && (OPEN_REVIEW_CASE_STATUSES as readonly string[]).includes(facts.claim_status);
  const expiresAt = facts.expires_at ? new Date(facts.expires_at) : null;
  const expired = facts.invitation_status === 'expired' || (facts.invitation_status === 'pending' && expiresAt !== null && expiresAt.getTime() <= Date.now());
  const state: RelationshipInvitation['state'] = claimOpen
    ? 'claimed'
    : facts.invitation_status === 'accepted' && facts.claim_resolution === 'rejected'
      ? 'refused'
      : facts.invitation_status === 'pending' && !expired
        ? 'sent'
        : expired
          ? 'expired'
          : 'none';
  return { state, expiresAt: state === 'sent' && expiresAt ? expiresAt.toISOString() : null, canSend: !claimOpen };
}

function privateSideOf(row: RelRow, role: RelationshipRole, established: boolean, f: InviteFacts | undefined): RelationshipView['privateSide'] {
  if (!established || !f || f.shown || (role !== 'teacher' && role !== 'student')) return null;
  const mine = role === 'teacher' ? f.teacher_public : f.student_public;
  const theirs = role === 'teacher' ? f.student_public : f.teacher_public;
  const theyChoose = role === 'teacher' ? f.student_claimed : f.teacher_claimed;
  return { you: !mine, them: !theirs && theyChoose };
}

async function toViews(db: Executor, rows: RelRow[], viewer: Viewer): Promise<RelationshipView[]> {
  const visible = rows.map((row) => ({ row, role: roleOf(row, viewer) })).filter((v): v is { row: RelRow; role: RelationshipRole } => v.role !== null);
  if (visible.length === 0) return [];
  const periods = await periodsOf(db, visible.map((v) => v.row.id));
  const refs = await peopleRefs([...new Set(visible.flatMap((v) => [v.row.teacherPersonId, v.row.studentPersonId]))]);
  const reviews = await reviewsOf(db, visible, viewer);
  const facts = await inviteFactsOf(db, visible);
  const sent = await filesOfRelationships(db, visible.map((v) => v.row.id));
  const reminded = await remindersOf(db, visible.filter((v) => v.role === 'student' && v.row.status === 'pending_teacher').map((v) => v.row));
  const now = Date.now();
  return visible.map(({ row, role }) => {
    const waiting = row.status === 'pending_teacher';
    const nextReminder = waiting && role === 'student' ? reminderFrom(row, reminded.get(row.id) ?? null) : null;
    const own = periods.get(row.id) ?? [];
    const established = row.status === 'verified' || row.status === 'in_arbitration';
    const historical = established && isHistorical(own);
    const byTeacher = row.verificationPath === 'teacher_approval';
    // A teacher's reason; a refused historical claim carries the reviewers' words in `review` (M10a).
    const reason = row.status !== 'rejected' || !byTeacher ? null : isRejectionReason(row.statusReason) ? row.statusReason : 'details';
    return {
      id: row.id,
      status: row.status,
      statusLabel: historical ? 'Verified · training ended' : STATUS_LABELS[row.status],
      viewerRole: role,
      teacher: refs.get(row.teacherPersonId)!,
      student: refs.get(row.studentPersonId)!,
      lineage: { id: row.lineageId, slug: row.lineageSlug, name: row.lineageName },
      periods: own,
      trainingStart: earliestStart(own),
      historical,
      visibility: row.visibility,
      shown: facts.get(row.id)?.shown === true,
      prefersDisplayPrimary: row.prefersDisplayPrimary,
      isDisplayPrimary: row.isDisplayPrimary,
      rejection: reason ? { reason, text: rejectionReasonText(reason) } : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      confirmedAt: row.confirmedAt?.toISOString() ?? null,
      can: {
        approve: role === 'teacher' && row.status === 'pending_teacher',
        reject: role === 'teacher' && row.status === 'pending_teacher',
        withdraw: role === 'student' && (row.status === 'pending_teacher' || row.status === 'rejected' || row.status === 'under_review' || row.status === 'awaiting_claim'),
        // A refused historical claim is not corrected: the student sends a new claim (M10a).
        resubmit: role === 'student' && row.status === 'rejected' && byTeacher,
        end: (role === 'teacher' || role === 'student') && established && hasOngoing(own),
      },
      waitingDays: waiting ? Math.max(0, Math.floor((now - row.updatedAt.getTime()) / DAY_MS)) : null,
      reminder: nextReminder ? { now: nextReminder.getTime() <= now, from: nextReminder.toISOString() } : null,
      privateSide: privateSideOf(row, role, established, facts.get(row.id)),
      note: row.requestNote,
      viaInviteLink: (role === 'teacher' || role === 'reviewer') && row.viaInviteLink,
      verificationPath: row.verificationPath,
      review: reviews.get(row.id) ?? null,
      // M10b: the label is for the student and the reviewers only (the milestone's In scope 1).
      unclaimedRecord: (role === 'student' || role === 'reviewer') && facts.get(row.id)?.unclaimed === true,
      invitation: role === 'student' && row.status === 'awaiting_claim' && facts.has(row.id) ? invitationOf(facts.get(row.id)!) : null,
      approvedByUnverifiedInstructor: facts.get(row.id)?.unverified === true,
      evidence: (sent.get(row.id) ?? []).map((f) => fileView(f, f.uploadedByUserId === viewer.userId || role === 'teacher')),
    };
  });
}

export async function viewerOf(db: Executor, p: Principal): Promise<Viewer> {
  const [own] = await db
    .select({ id: person.id })
    .from(person)
    .where(and(eq(person.claimedByUserId, p.user.id), isNull(person.deletedAt)));
  return { userId: p.user.id, personId: own?.id ?? null, reviewer: hasStaff2FA(p) };
}

export async function rowById(db: Executor, id: string, lock = false): Promise<RelRow | null> {
  const query = db
    .select(relColumns)
    .from(teachingRelationship)
    .innerJoin(lineage, eq(lineage.id, teachingRelationship.lineageId))
    .where(eq(teachingRelationship.id, id));
  const [row] = lock ? await query.for('update', { of: teachingRelationship }) : await query;
  return row ?? null;
}

export async function viewOf(db: Executor, id: string, viewer: Viewer): Promise<RelationshipView> {
  const row = await rowById(db, id);
  const [view] = row ? await toViews(db, [row], viewer) : [];
  if (!view) throw notFound();
  return view;
}

/** One answer for a request that does not exist and one the viewer may not see (plan §6.4). */
function notFound(): ServiceError {
  return new ServiceError('NOT_FOUND', 'No such request.');
}

// --- Reads -------------------------------------------------------------------------------------

/** relationships.get: one relationship, for its student, its teacher or a reviewer; 404 for anyone else. */
export async function getRelationship(principal: Principal | null, input: z.input<typeof relationshipIdInput>): Promise<RelationshipView> {
  const p = requireUser(principal);
  const parsed = relationshipIdInput.safeParse(input);
  if (!parsed.success) throw notFound();
  const db = getDb();
  return viewOf(db, parsed.data.id, await viewerOf(db, p));
}

export interface MyTeachers {
  hasProfile: boolean;
  /** Established links (verified, in arbitration), the current before the historical. */
  teachers: RelationshipView[];
  /** Requests waiting for a teacher or declined (to correct and send again). */
  requests: RelationshipView[];
}

/** relationships.mine: the signed-in account's own teachers and requests (as the student). */
export async function myTeachers(principal: Principal | null): Promise<MyTeachers> {
  const p = requireUser(principal);
  const db = getDb();
  const viewer = await viewerOf(db, p);
  if (!viewer.personId) return { hasProfile: false, teachers: [], requests: [] };
  const rows = await db
    .select(relColumns)
    .from(teachingRelationship)
    .innerJoin(lineage, eq(lineage.id, teachingRelationship.lineageId))
    .where(
      and(
        eq(teachingRelationship.studentPersonId, viewer.personId),
        inArray(teachingRelationship.status, ['pending_teacher', 'awaiting_claim', 'under_review', 'rejected', 'verified', 'in_arbitration']),
      ),
    )
    .orderBy(desc(teachingRelationship.createdAt), desc(teachingRelationship.id))
    .limit(100);
  const views = await toViews(db, rows, { ...viewer, reviewer: false });
  const teachers = views
    .filter((v) => v.status === 'verified' || v.status === 'in_arbitration')
    .sort((a, b) => Number(a.historical) - Number(b.historical) || a.teacher.name.value.localeCompare(b.teacher.name.value, 'en'));
  return { hasProfile: true, teachers, requests: views.filter((v) => v.status !== 'verified' && v.status !== 'in_arbitration') };
}

export interface StudentRequests {
  hasProfile: boolean;
  /** Requests waiting for this teacher, oldest first. */
  requests: RelationshipView[];
  /** Established students, the current before the historical. */
  students: RelationshipView[];
  allowance: { approved: number; limit: number | null; planName: string };
  /** A Student account's plan approves no one: the page says how to switch to Sifu. */
  accountType: 'student' | 'sifu';
  /** Only at a real limit, where a request waits because of it (plan §5.6). */
  upgrade: UpgradeOffer | null;
}

/** relationships.incoming: the requests waiting for the signed-in teacher, their students and the allowance. */
export async function studentRequests(principal: Principal | null): Promise<StudentRequests> {
  const p = requireUser(principal);
  const db = getDb();
  const viewer = await viewerOf(db, p);
  const offer = await approvalOffer(db, p.user.id, viewer.personId ? await waitingRequests(db, viewer.personId) : 0);
  const plan = await effectivePlan({ kind: 'user', userId: p.user.id }, { db });
  const allowance = { approved: offer.approved, limit: offer.limit, planName: planSummary(plan.plan).name };
  const accountType = plan.accountType;
  if (!viewer.personId) return { hasProfile: false, requests: [], students: [], allowance, accountType, upgrade: null };
  const rows = await db
    .select(relColumns)
    .from(teachingRelationship)
    .innerJoin(lineage, eq(lineage.id, teachingRelationship.lineageId))
    .innerJoin(person, and(eq(person.id, teachingRelationship.studentPersonId), isNull(person.deletedAt)))
    .where(
      and(
        eq(teachingRelationship.teacherPersonId, viewer.personId),
        inArray(teachingRelationship.status, ['pending_teacher', 'verified', 'in_arbitration']),
      ),
    )
    .orderBy(asc(teachingRelationship.createdAt), asc(teachingRelationship.id))
    .limit(200);
  const views = await toViews(db, rows, { ...viewer, reviewer: false });
  const students = views
    .filter((v) => v.status !== 'pending_teacher')
    .sort((a, b) => Number(a.historical) - Number(b.historical) || a.student.name.value.localeCompare(b.student.name.value, 'en'));
  return { hasProfile: true, requests: views.filter((v) => v.status === 'pending_teacher'), students, allowance, accountType, upgrade: offer.upgrade };
}

export interface RequestOptions {
  /** Every lineage on record, by name. */
  lineages: { id: string; slug: string; name: string }[];
  /** Published schools, by name: city level only (plan §6.4). */
  schools: { id: string; name: string; city: string; countryCode: string }[];
  /** The earliest year a period may start. */
  earliestYear: number;
  maxPeriods: number;
}

/** relationships.options: what the request form offers. */
export async function requestOptions(principal: Principal | null): Promise<RequestOptions> {
  requireUser(principal);
  const db = getDb();
  const lineages = await db
    .select({ id: lineage.id, slug: lineage.slug, name: lineage.name })
    .from(lineage)
    .where(isNull(lineage.deletedAt))
    .orderBy(asc(lineage.name), asc(lineage.id))
    .limit(500);
  const schools = await db
    .select({ id: school.id, name: school.name, city: place.name, countryCode: place.countryCode })
    .from(school)
    .innerJoin(place, eq(place.id, school.placeId))
    .where(and(eq(school.status, 'active'), isNull(school.deletedAt)))
    .orderBy(asc(school.name), asc(school.id))
    .limit(500);
  return { lineages, schools, earliestYear: EARLIEST_TRAINING_YEAR, maxPeriods: MAX_PERIODS };
}

// --- Shared checks -----------------------------------------------------------------------------

export interface PeriodRow {
  startsOn: string | null;
  endsOn: string | null;
  precision: Precision;
  ongoing: boolean;
  schoolId: string | null;
  sortOrder: number;
}

function parseDate(value: string | null): PartialDate | null | 'bad' {
  if (value === null) return null;
  return parsePartialDate(value) ?? 'bad';
}

/**
 * The training periods as rows, or field errors keyed `periods.<i>.from|to|schoolId`. A period has
 * a start (a year, a month or a day) and either an end or "ongoing"; both ends keep the coarser of
 * their precisions. No date before EARLIEST_TRAINING_YEAR or after today (UTC).
 */
export async function checkPeriods(db: Executor, input: z.output<typeof periods>, today = todayUtc()): Promise<{ rows: PeriodRow[]; fields: Record<string, string> }> {
  const fields: Record<string, string> = {};
  const rows: PeriodRow[] = [];
  const schoolIds = [...new Set(input.map((p) => p.schoolId).filter((id): id is string => Boolean(id)))];
  const listed = new Set(
    schoolIds.length === 0
      ? []
      : (
          await db
            .select({ id: school.id })
            .from(school)
            .where(and(inArray(school.id, schoolIds), eq(school.status, 'active'), isNull(school.deletedAt)))
        ).map((s) => s.id),
  );
  input.forEach((period, i) => {
    const key = (field: string) => `periods.${i}.${field}`;
    const from = parseDate(period.from);
    const to = parseDate(period.to);
    if (from === null) fields[key('from')] = 'Give the year you started (and the month, if you know it).';
    else if (from === 'bad') fields[key('from')] = 'Write the start as a year (2019), a month (2019-04) or a date (2019-04-12).';
    else if (Number(from.firstDay.slice(0, 4)) < EARLIEST_TRAINING_YEAR) fields[key('from')] = `The start can't be before ${EARLIEST_TRAINING_YEAR}.`;
    else if (from.firstDay > today) fields[key('from')] = "The start can't be in the future.";
    if (period.ongoing && to !== null) fields[key('to')] = 'Leave the end empty for training that goes on.';
    else if (!period.ongoing && to === null) fields[key('to')] = 'Give the year the training ended, or mark it as ongoing.';
    else if (to === 'bad') fields[key('to')] = 'Write the end as a year (2021), a month (2021-06) or a date (2021-06-30).';
    else if (to !== null && to.firstDay > today) fields[key('to')] = "The end can't be in the future.";
    if (period.schoolId && !listed.has(period.schoolId)) fields[key('schoolId')] = 'Choose a school from the list.';
    if (from === null || from === 'bad' || to === 'bad' || fields[key('from')] || fields[key('to')]) return;
    const precision = to ? coarser(from.precision, to.precision) : from.precision;
    const start = atPrecision(from, precision);
    const end = to ? atPrecision(to, precision) : null;
    if (end && end.firstDay < start.firstDay) {
      fields[key('to')] = "The end can't be before the start.";
      return;
    }
    rows.push({ startsOn: start.firstDay, endsOn: end?.firstDay ?? null, precision, ongoing: period.ongoing, schoolId: period.schoolId ?? null, sortOrder: i });
  });
  return { rows, fields };
}

/**
 * Whether the edge teacher → student would close a cycle: the student is already the teacher's
 * teacher, directly or further up, over established relationships (verified, in arbitration) of
 * any lineage and any visibility. Read from the base table, never v_public_edge (plan §6.3).
 */
export async function closesCycle(db: Executor, teacherId: string, studentId: string): Promise<boolean> {
  const result = await db.execute<{ cycle: boolean }>(sql`
WITH RECURSIVE up(id) AS (
  SELECT ${teacherId}::uuid
  UNION
  SELECT tr.teacher_person_id
    FROM up JOIN teaching_relationship tr ON tr.student_person_id = up.id
   WHERE tr.status IN ('verified', 'in_arbitration')
)
SELECT EXISTS (SELECT 1 FROM (SELECT id FROM up LIMIT ${CYCLE_WALK_CAP}) a WHERE a.id = ${studentId}::uuid) AS cycle`);
  return result.rows[0]?.cycle === true;
}

export const CYCLE_MESSAGE =
  'This would create a cycle: this teacher is already recorded below you in the lineage, as your student or your student’s student. A person can’t be their own teacher’s teacher.';

/**
 * The lineage of a request that names none: the lineage of the teacher's own primary public line,
 * else of any public link of theirs, else a lineage the teacher founded. A default with no D number
 * (docs/adr/0011-teacher-requests.md); null when none fits, and the form asks for one.
 */
async function lineageFor(db: Executor, teacherId: string): Promise<string | null> {
  const result = await db.execute<{ id: string }>(sql`
SELECT id::text AS id FROM (
  (SELECT e.lineage_id AS id, 0 AS rank, e.is_display_primary AS primary_line, e.created_at
     FROM v_public_edge e WHERE e.student_person_id = ${teacherId}::uuid)
  UNION ALL
  (SELECT e.lineage_id, 1, false, e.created_at FROM v_public_edge e WHERE e.teacher_person_id = ${teacherId}::uuid)
  UNION ALL
  (SELECT l.id, 2, false, l.created_at FROM lineage l WHERE l.root_person_id = ${teacherId}::uuid AND l.deleted_at IS NULL)
) c
ORDER BY rank, primary_line DESC, created_at, id
LIMIT 1`);
  return result.rows[0]?.id ?? null;
}

/** A lineage that exists (not deleted), or null. */
async function lineageExists(db: Executor, id: string): Promise<boolean> {
  const [row] = await db.select({ id: lineage.id }).from(lineage).where(and(eq(lineage.id, id), isNull(lineage.deletedAt)));
  return Boolean(row);
}

/** The event an idempotency key already recorded for this account, if any. */
export async function replayOf(db: Executor, userId: string, key: string) {
  const [row] = await db
    .select({ relationshipId: relationshipEvent.relationshipId, fromStatus: relationshipEvent.fromStatus, toStatus: relationshipEvent.toStatus, reason: relationshipEvent.reason })
    .from(relationshipEvent)
    .where(and(eq(relationshipEvent.actorUserId, userId), eq(relationshipEvent.idempotencyKey, key)));
  return row ?? null;
}

export function keyReused(): ServiceError {
  return new ServiceError('CONFLICT', 'This request key was already used for another change. Reload the page and try again.');
}

/** The person's names for an e-mail: the Latin-script display name, then the first name in its own script. */
export async function namesFor(db: Executor, personId: string): Promise<NameData[]> {
  const rows = await db
    .select({ value: personName.value, lang: personName.lang, kind: personName.kind, isPrimary: personName.isPrimary })
    .from(personName)
    .where(eq(personName.personId, personId))
    .orderBy(desc(personName.isPrimary), asc(personName.sortOrder), asc(personName.id));
  const primary = rows.find((r) => r.isPrimary);
  const original = rows.find((r) => !r.isPrimary && r.kind === 'name');
  return [primary, original].filter((r): r is NonNullable<typeof r> => Boolean(r)).map((r) => ({ value: r.value, lang: r.lang }));
}

/** The account behind a person (the claimed owner), for notifications and e-mail. */
export async function accountOf(db: Executor, personId: string): Promise<{ id: string; email: string } | null> {
  const [row] = await db
    .select({ id: authUser.id, email: authUser.email })
    .from(person)
    .innerJoin(authUser, eq(authUser.id, person.claimedByUserId))
    .where(and(eq(person.id, personId), isNull(person.deletedAt)));
  return row ?? null;
}

export const url = (path: string) => new URL(path, appUrl()).toString();

export async function writePeriods(tx: Transaction, relationshipId: string, rows: PeriodRow[]): Promise<void> {
  await tx.delete(trainingPeriod).where(eq(trainingPeriod.relationshipId, relationshipId));
  if (rows.length > 0) await tx.insert(trainingPeriod).values(rows.map((r) => ({ ...r, relationshipId })));
}

export async function recordEvent(
  tx: Transaction,
  event: { relationshipId: string; from: RelationshipStatus | null; to: RelationshipStatus; actor: Principal; role: string; reason?: string | null; key: string | null },
): Promise<string> {
  const id = uuidv7();
  await tx.insert(relationshipEvent).values({
    id,
    relationshipId: event.relationshipId,
    fromStatus: event.from,
    toStatus: event.to,
    actorUserId: event.actor.user.id,
    actorRole: event.role,
    reason: event.reason ?? null,
    idempotencyKey: event.key,
  });
  return id;
}

/** A unique violation of the idempotency key: another call with the key committed first. */
export function isKeyConflict(error: unknown): boolean {
  const pg = pgErrorOf(error);
  return pg?.code === '23505' && pg.constraint === 'relationship_event_idempotency_key';
}

export function isActiveConflict(error: unknown): boolean {
  const pg = pgErrorOf(error);
  return pg?.code === '23505' && pg.constraint === 'teaching_relationship_active_key';
}

export const DUPLICATE_MESSAGE = 'You already have a request or a confirmed link with this teacher in this lineage. See My teachers.';

/** Takes the per-student request lock: a student's requests and resubmits see each other's checks. */
export async function lockStudentRequests(tx: Transaction, studentId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${REQUEST_LOCK_SPACE}::int, hashtext(${studentId}::text))`);
}

/**
 * Refuses one more pending request when the student already has MAX_PENDING_REQUESTS waiting
 * (M10a: requests to a teacher and historical claims under review together; M10b: and invitations
 * of a teacher who has not joined yet, awaiting_claim).
 */
export async function checkPendingCap(tx: Transaction, studentId: string): Promise<void> {
  const [pending] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(teachingRelationship)
    .where(and(eq(teachingRelationship.studentPersonId, studentId), inArray(teachingRelationship.status, ['pending_teacher', 'under_review', 'awaiting_claim'])));
  if ((pending?.n ?? 0) >= MAX_PENDING_REQUESTS) {
    throw new ServiceError('TOO_MANY_REQUESTS', `You have ${MAX_PENDING_REQUESTS} requests waiting for an answer. Wait for some of them, or withdraw one, before you send another.`);
  }
}

/**
 * Refuses one more request (new or corrected; M10a: or a historical claim, under_review; M10b: or
 * an invitation of a teacher who has no account, awaiting_claim) above the
 * request window (REQUESTS_PER_WINDOW, REQUESTS_TO_ONE_TEACHER_PER_WINDOW). Returns how many requests to this teacher the account sent in
 * the window before this one. Under the student's request lock, so parallel requests count each other.
 *
 * Only the account's own requests count: a new request or claim (from no status) and a corrected
 * one (`resubmitted`). A reviewer's assign, unassign and needs_info events also lead into
 * under_review with the reviewer as actor; they are not requests (M10a review, code-2).
 */
export async function checkRequestWindow(tx: Transaction, userId: string, teacherId: string): Promise<{ toTeacher: number }> {
  const result = await tx.execute<{ total: number; to_teacher: number }>(sql`
SELECT count(*)::int AS total, (count(*) FILTER (WHERE tr.teacher_person_id = ${teacherId}::uuid))::int AS to_teacher
  FROM relationship_event e
  JOIN teaching_relationship tr ON tr.id = e.relationship_id
 WHERE e.actor_user_id = ${userId}::uuid
   AND e.to_status IN ('pending_teacher', 'under_review', 'awaiting_claim')
   AND (e.from_status IS NULL OR e.reason = 'resubmitted')
   AND e.created_at > now() - make_interval(hours => ${REQUEST_WINDOW_HOURS}::int)`);
  const counts = result.rows[0] ?? { total: 0, to_teacher: 0 };
  if (counts.to_teacher >= REQUESTS_TO_ONE_TEACHER_PER_WINDOW) throw new ServiceError('TOO_MANY_REQUESTS', TEACHER_REQUEST_LIMIT_MESSAGE);
  if (counts.total >= REQUESTS_PER_WINDOW) throw new ServiceError('TOO_MANY_REQUESTS', REQUEST_LIMIT_MESSAGE);
  return { toTeacher: counts.to_teacher };
}

/**
 * Notifies the teacher of a new or corrected request: a dashboard notification and, when `email`,
 * an e-mail. A new request is e-mailed only when the student sent this teacher no other request in
 * the window (at most one request e-mail per student and teacher a day; M09 review, security-2). A
 * corrected request is always e-mailed: it answers the teacher's own decline, so it cannot loop
 * without the teacher, and the request window bounds it.
 */
async function tellTeacher(
  tx: Transaction,
  rel: { id: string; teacherPersonId: string; studentPersonId: string; lineageName: string },
  rows: PeriodRow[],
  eventId: string,
  resubmitted: boolean,
  email: boolean,
) {
  const teacher = await accountOf(tx, rel.teacherPersonId);
  if (!teacher) return;
  const payload = { relationshipId: rel.id, resubmitted };
  // As for an approval: no e-mail without the student's name, and no greeting without the teacher's.
  const studentNames = email ? await namesFor(tx, rel.studentPersonId) : [];
  if (studentNames.length === 0) {
    await notify(tx, teacher.id, 'relationship.requested', payload);
    return;
  }
  const recipientNames = await namesFor(tx, rel.teacherPersonId);
  const starts = rows.map((r) => (r.startsOn ? toPrefix(r.startsOn, r.precision as 'year' | 'month' | 'day') : null)).filter((s): s is string => s !== null);
  const first = starts.sort((a, b) => `${a}-01-01`.slice(0, 10).localeCompare(`${b}-01-01`.slice(0, 10)))[0];
  await notify(tx, teacher.id, 'relationship.requested', payload, {
    email: {
      template: 'relationship-requested',
      idempotencyKey: `relationship-requested:${eventId}`,
      data: {
        studentNames,
        trainingStart: first ? formatPartialDate(first) : 'Dates not given',
        lineageName: rel.lineageName,
        resubmitted,
        queueUrl: url('/dashboard/students/requests'),
        ...(recipientNames.length > 0 ? { recipientNames } : {}),
      },
    },
  });
}

/** What the audit log keeps of periods: precisions and flags, no dates of a person's life beyond the year. */
export function periodShape(rows: PeriodRow[]) {
  return rows.map((r) => ({ precision: r.precision, ongoing: r.ongoing, startYear: r.startsOn?.slice(0, 4) ?? null, endYear: r.endsOn?.slice(0, 4) ?? null, school: r.schoolId !== null }));
}

// --- request -----------------------------------------------------------------------------------

/**
 * relationships.request: the signed-in student names a teacher (a public person with an account),
 * a lineage (or the teacher's own) and one or more training periods. The request is pending_teacher
 * and involved_only (DEFAULT D03): only the two of them and the reviewers see it. The teacher gets a
 * dashboard notification and an e-mail.
 */
export async function requestTeacher(principal: Principal | null, raw: RequestInput, meta: RequestMeta): Promise<RelationshipResult> {
  const p = requireUser(principal);
  const parsed = requestInput.safeParse(raw);
  if (!parsed.success) throw await withFormChecks(fieldErrors(parsed.error), raw);
  const input = parsed.data;
  const db = getDb();
  const viewer = await viewerOf(db, p);
  if (!viewer.personId) throw new ServiceError('NOT_FOUND', 'Set up your profile before you name your teachers.');
  const studentId = viewer.personId;

  try {
    const outcome = await db.transaction(async (tx) => {
      // One request of a student at a time: the duplicate, pending and cycle checks see each other.
      await lockStudentRequests(tx, studentId);
      const replay = await replayOf(tx, p.user.id, input.idempotencyKey);
      if (replay) {
        // The same key replays only the same request: a request event (not a resubmit) to the same
        // teacher, in the lineage asked for. A key sent again with another teacher (a form brought
        // back by the browser's Back button, an API retry with a corrected body) is refused.
        if (replay.fromStatus !== null || replay.toStatus !== 'pending_teacher') throw keyReused();
        const [earlier] = await tx
          .select({ teacherId: teachingRelationship.teacherPersonId, lineageId: teachingRelationship.lineageId })
          .from(teachingRelationship)
          .where(eq(teachingRelationship.id, replay.relationshipId));
        if (!earlier || earlier.teacherId !== input.teacherId || (input.lineageId && earlier.lineageId !== input.lineageId)) throw keyReused();
        return { id: replay.relationshipId, replayed: true };
      }

      // Every field error of the submit at once (M09 review, screens-4): the teacher, the lineage
      // (inferred only from a teacher who can be asked) and the periods.
      const teacherId = input.teacherId;
      const teacherError = await teacherRefusal(tx, teacherId, studentId, { mustBePublic: true });
      const { lineageId, fields: lineageFields } = await checkLineage(tx, input.lineageId ?? null, teacherError ? null : teacherId);
      const { rows, fields: periodFields } = await checkPeriods(tx, input.periods);
      const fields = { ...(teacherError ? { teacherId: teacherError } : {}), ...lineageFields, ...periodFields };
      if (Object.keys(fields).length > 0 || !lineageId) throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', fields);

      const [duplicate] = await tx
        .select({ id: teachingRelationship.id })
        .from(teachingRelationship)
        .where(
          and(
            eq(teachingRelationship.teacherPersonId, teacherId),
            eq(teachingRelationship.studentPersonId, studentId),
            eq(teachingRelationship.lineageId, lineageId),
            inArray(teachingRelationship.status, ['pending_teacher', 'awaiting_claim', 'under_review', 'verified', 'in_arbitration']),
          ),
        );
      if (duplicate) throw new ServiceError('CONFLICT', DUPLICATE_MESSAGE, { teacherId: DUPLICATE_MESSAGE });

      await checkPendingCap(tx, studentId);
      const window = await checkRequestWindow(tx, p.user.id, teacherId);

      // Early, so the student learns it now; the approval checks it again under the global lock.
      if (await closesCycle(tx, teacherId, studentId)) throw new ServiceError('CONFLICT', CYCLE_MESSAGE, { teacherId: CYCLE_MESSAGE });

      const id = uuidv7();
      // DEFAULT D03: pending requests are involved_only.
      await tx.insert(teachingRelationship).values({
        id,
        teacherPersonId: teacherId,
        studentPersonId: studentId,
        lineageId,
        status: 'pending_teacher',
        visibility: 'involved_only',
        verificationPath: 'teacher_approval',
        requestedByUserId: p.user.id,
        // DEFAULT D05: a wish, applied on approval; visual only.
        prefersDisplayPrimary: input.displayPrimary,
        requestNote: noteOf(input.note),
        viaInviteLink: input.viaInviteLink,
      });
      await writePeriods(tx, id, rows);
      const eventId = await recordEvent(tx, { relationshipId: id, from: null, to: 'pending_teacher', actor: p, role: 'student', key: input.idempotencyKey });
      await writeAudit(tx, {
        action: 'relationship.request',
        actorUserId: p.user.id,
        actorRole: p.user.role,
        subjectType: 'teaching_relationship',
        subjectId: id,
        after: { status: 'pending_teacher', visibility: 'involved_only', teacherPersonId: teacherId, studentPersonId: studentId, lineageId, periods: periodShape(rows), prefersDisplayPrimary: input.displayPrimary, lineageInferred: !input.lineageId, viaInviteLink: input.viaInviteLink },
        requestId: meta.requestId,
        ipHmac: meta.ipHmac,
      });
      const [l] = await tx.select({ name: lineage.name }).from(lineage).where(eq(lineage.id, lineageId));
      await tellTeacher(tx, { id, teacherPersonId: teacherId, studentPersonId: studentId, lineageName: l!.name }, rows, eventId, false, window.toTeacher === 0);
      return { id, replayed: false };
    });
    return { relationship: await viewOf(db, outcome.id, viewer), replayed: outcome.replayed };
  } catch (error) {
    if (isActiveConflict(error)) throw new ServiceError('CONFLICT', DUPLICATE_MESSAGE, { teacherId: DUPLICATE_MESSAGE });
    if (isKeyConflict(error)) throw keyReused();
    throw error;
  }
}

export function fieldErrors(error: z.ZodError): ServiceError {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.map(String).join('.') : 'form';
    fields[key] ??= issue.message;
  }
  return new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', fields);
}

/**
 * The schema's refusal of a request or a corrected request, with the field errors of the parts
 * that are well formed themselves: the periods (checkPeriods) and a lineage that does not exist. So
 * one submit names every field to correct (M09 review, screens-4), even when the teacher is missing.
 */
async function withFormChecks(error: ServiceError, raw: unknown): Promise<ServiceError> {
  const fields: Record<string, string> = { ...error.fields };
  const body = raw !== null && typeof raw === 'object' ? (raw as { periods?: unknown; lineageId?: unknown }) : {};
  const db = getDb();
  const given = periods.safeParse(body.periods);
  if (given.success && !Object.keys(fields).some((key) => key === 'periods' || key.startsWith('periods.'))) {
    for (const [key, message] of Object.entries((await checkPeriods(db, given.data)).fields)) fields[key] ??= message;
  }
  const lineageId = z.uuid().safeParse(body.lineageId);
  if (lineageId.success && !fields.lineageId && !(await lineageExists(db, lineageId.data))) fields.lineageId = LINEAGE_UNKNOWN;
  return new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', fields);
}

const NO_ACCOUNT_MESSAGE = 'This teacher is not on WingChunRoots yet. Send your request with an invitation instead: the form offers it when you choose them.';
/** A living person's record the archive keeps (stewardship platform): nobody can answer for it. */
const ARCHIVE_KEPT_MESSAGE = 'The archive keeps this record, so nobody can answer a request for it. Report the record if it is about your teacher and should be theirs.';
/** M10a: the field error of a historical or deceased teacher in the request form (they are confirmed by review). */
export const HISTORICAL_TEACHER_MESSAGE =
  'This teacher is a historical record: the review committee confirms training with them, from your evidence. Use “Name a historical teacher” instead.';
const LINEAGE_UNKNOWN = 'Choose a lineage from the list.';

/**
 * Why `teacherId` cannot be asked to confirm `studentId`'s training, as the field error of
 * `teacherId`, or null when they can: the profile exists (not removed), is not the student's own, has
 * an account and is a living person. Out of scope for M09: teachers without an account and
 * historical teachers (the review path, plan §6.7). A new request also needs the teacher to be public
 * (`mustBePublic`: the student found them in search); a corrected one does not, the student knows
 * them already (M09 review, code-4).
 */
async function teacherRefusal(db: Executor, teacherId: string, studentId: string, options: { mustBePublic: boolean }): Promise<string | null> {
  const [teacher] = await db
    .select({ id: person.id, claimedBy: person.claimedByUserId, stewardship: person.stewardship, kind: person.kind, lifeStatus: person.lifeStatus, isPublic: sql<boolean>`EXISTS (SELECT 1 FROM v_public_person vp WHERE vp.id = ${teacherId}::uuid)` })
    .from(person)
    .where(and(eq(person.id, teacherId), isNull(person.deletedAt)));
  if (!teacher || (options.mustBePublic && !teacher.isPublic)) return 'Choose your teacher from the search.';
  if (teacher.id === studentId) return 'You can’t name yourself as your teacher.';
  // M10a: a historical or deceased teacher is confirmed by the review committee, with evidence.
  if (teacher.kind === 'historical' || teacher.lifeStatus === 'deceased') return HISTORICAL_TEACHER_MESSAGE;
  // ADR 0056: an unclaimed record goes with an invitation (relationships.invite with teacherId).
  if (!teacher.claimedBy || teacher.kind !== 'living') return teacher.stewardship === 'platform' ? ARCHIVE_KEPT_MESSAGE : NO_ACCOUNT_MESSAGE;
  return null;
}

/**
 * The lineage of a request: the one asked for when it exists, else the teacher's own (lineageFor),
 * with the field error of `lineageId` when neither fits. `teacherId` is null when the teacher cannot
 * be asked: no lineage is inferred from them, and no lineage error is given for it.
 */
export async function checkLineage(db: Executor, asked: string | null, teacherId: string | null): Promise<{ lineageId: string | null; fields: Record<string, string> }> {
  if (asked) return (await lineageExists(db, asked)) ? { lineageId: asked, fields: {} } : { lineageId: null, fields: { lineageId: LINEAGE_UNKNOWN } };
  if (!teacherId) return { lineageId: null, fields: {} };
  const own = await lineageFor(db, teacherId);
  return own ? { lineageId: own, fields: {} } : { lineageId: null, fields: { lineageId: 'Choose the lineage this training belongs to.' } };
}

// --- Transitions on an existing relationship ---------------------------------------------------

type Action = 'approve' | 'reject' | 'withdraw' | 'resubmit' | 'end' | 'remind';

const ALLOWED_ROLE: Record<Action, readonly RelationshipRole[]> = {
  approve: ['teacher'],
  reject: ['teacher'],
  withdraw: ['student'],
  resubmit: ['student'],
  end: ['teacher', 'student'],
  remind: ['student'],
};

const FORBIDDEN_TEXT: Record<Action, string> = {
  approve: 'Only the teacher named in the request can approve it.',
  reject: 'Only the teacher named in the request can decline it.',
  withdraw: 'Only the student who sent the request can withdraw it.',
  resubmit: 'Only the student who sent the request can correct it.',
  end: 'Only the student or the teacher can mark the training as ended.',
  remind: 'Only the student who sent the request can send a reminder.',
};

/** 404 for a stranger (plan §6.4), 403 for a participant or reviewer whose side may not do this. */
function authorize(row: RelRow, viewer: Viewer, action: Action): RelationshipRole {
  const role = roleOf(row, viewer);
  if (role === null) throw notFound();
  if (!ALLOWED_ROLE[action].includes(role)) throw new ServiceError('FORBIDDEN', FORBIDDEN_TEXT[action]);
  return role;
}

function notWaiting(status: RelationshipStatus): ServiceError {
  const why =
    status === 'withdrawn'
      ? 'The student has withdrawn it.'
      : status === 'rejected'
        ? 'It was declined.'
        : status === 'verified' || status === 'in_arbitration'
          ? 'It was approved already.'
          : 'It is no longer waiting for an answer.';
  return new ServiceError('CONFLICT', `This request can't be answered now. ${why}`);
}

/** The replayed outcome of a key this account used before, or null when the key is new. */
async function replayFor(tx: Transaction, p: Principal, key: string, relationshipId: string, expect: { to: RelationshipStatus; reason?: string | null }) {
  const replay = await replayOf(tx, p.user.id, key);
  if (!replay) return null;
  if (replay.relationshipId !== relationshipId || replay.toStatus !== expect.to || (expect.reason !== undefined && replay.reason !== expect.reason)) throw keyReused();
  return { id: relationshipId, replayed: true };
}

/** The tags the public cache of a relationship's two people carries, with every teacher above them. */
export async function publicTags(tx: Executor, row: Pick<RelRow, 'teacherPersonId' | 'studentPersonId'>): Promise<string[]> {
  const tags = [...(await neighbourTags(tx, row.teacherPersonId, { ancestors: true })), ...(await neighbourTags(tx, row.studentPersonId, { ancestors: true }))];
  return [...new Set(tags)];
}

// --- approve -----------------------------------------------------------------------------------

/**
 * relationships.approve: the teacher confirms the request (see the top of this file for the order
 * of the checks). The link becomes verified, and public when both people are: each person is made
 * public only where publication.ts allows it (DEFAULT D03: the owner's latest publication consent is
 * a grant; no record, like a withdrawal, keeps the profile private and the link private with it, and
 * both sides are told so), and both sides get a notification and an e-mail. At the plan's limit the request stays pending and the error carries
 * requireEntitlement()'s refusal (`data.entitlement`) for the upgrade prompt. Approving a request
 * that is verified already changes nothing and sends nothing.
 */
export async function approveRelationship(principal: Principal | null, raw: z.input<typeof relationshipActionInput>, meta: RequestMeta): Promise<RelationshipResult> {
  const p = requireUser(principal);
  const parsed = relationshipActionInput.safeParse(raw);
  if (!parsed.success) throw fieldErrors(parsed.error);
  const input = parsed.data;
  const db = getDb();
  const viewer = await viewerOf(db, p);
  try {
    const outcome = await db.transaction(async (tx) => {
      // 1. One approval at a time, everywhere (plan §6.3).
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${VERIFY_LOCK}))`);
      const row = await rowById(tx, input.relationshipId, true);
      if (!row) throw notFound();
      authorize(row, viewer, 'approve');
      const replay = await replayFor(tx, p, input.idempotencyKey, row.id, { to: 'verified', reason: null });
      if (replay) return { ...replay, tags: [] as string[] };
      // Approved already (another tab, a retry with a new key): the same answer, nothing new.
      if (row.status === 'verified' || row.status === 'in_arbitration') return { id: row.id, replayed: true, tags: [] as string[] };
      if (row.status !== 'pending_teacher') throw notWaiting(row.status);
      // A removed profile's request waits for nobody (as in the dashboards): it is never approved.
      const [removed] = await tx
        .select({ id: person.id })
        .from(person)
        .where(and(inArray(person.id, [row.teacherPersonId, row.studentPersonId]), isNotNull(person.deletedAt)));
      if (removed) throw new ServiceError('CONFLICT', 'This request can no longer be answered: the profile was removed.');
      // ADR 0089: requests to a teacher profile on hold wait until the administrators decide.
      await refuseWhileHeld(tx, row.teacherPersonId);
      // Flows-core L3 (review 2026-11): the request of an erased account is withdrawn by the erasure
      // (account-erasure.ts), which holds this same global lock, so it is no longer pending here.

      // 2. The plan's allowance (DEFAULT D06), with withQuota's own lock after the global one.
      // DEFAULT D04/D13: a Sifu who chose the account type and is not verified yet ("Instructor
      // (unverified)") may approve; verification is apart from the plan (D04). The relationship
      // panel's "Approved by an unverified instructor" comes with instructor verification (M10b).
      const quota = await withQuota(
        tx,
        { kind: 'user', userId: p.user.id },
        'approve_students',
        async () => {
          // 3. The cycle check, on the base table, whatever the visibility.
          if (await closesCycle(tx, row.teacherPersonId, row.studentPersonId)) throw new ServiceError('CONFLICT', CYCLE_MESSAGE);
          // 4. Duplicate and self.
          if (row.teacherPersonId === row.studentPersonId) throw new ServiceError('CONFLICT', 'A person can’t be their own teacher.');
          const [duplicate] = await tx
            .select({ id: teachingRelationship.id })
            .from(teachingRelationship)
            .where(
              and(
                eq(teachingRelationship.teacherPersonId, row.teacherPersonId),
                eq(teachingRelationship.studentPersonId, row.studentPersonId),
                eq(teachingRelationship.lineageId, row.lineageId),
                inArray(teachingRelationship.status, [...PUBLIC_RELATIONSHIP_STATUSES]),
                ne(teachingRelationship.id, row.id),
              ),
            );
          if (duplicate) throw new ServiceError('CONFLICT', 'This student is already confirmed with you in this lineage.');
          return applyApproval(tx, p, row, input.idempotencyKey, meta);
        },
        { unit: row.studentPersonId },
      );
      if (!quota.ok) {
        const message =
          quota.code === 'quota'
            ? `${allowanceSentence({ one: 'student', many: 'students', verb: 'approved' }, quota.current, quota.limit, planSummary(quota.plan).name)} The request stays pending.`
            : 'Approving students needs a Sifu account. Change your account type in Settings, under Plan and billing; the request stays pending.';
        throw new ServiceError('ENTITLEMENT_REQUIRED', message, {}, { entitlement: quota });
      }
      return { id: row.id, replayed: false, tags: quota.value };
    });
    if (outcome.tags.length > 0) invalidatePublic(outcome.tags, 'procedure');
    return { relationship: await viewOf(db, outcome.id, viewer), replayed: outcome.replayed };
  } catch (error) {
    if (isKeyConflict(error)) throw keyReused();
    // M18 (In scope 5; DEFAULT M18, question 2): at a used-up allowance, one dashboard notice a month
    // (src/server/services/limit-notices.ts), written after the rollback.
    await tellLimitReached(p.user.id, 'approve_students', error);
    throw error;
  }
}

export interface VerifiedWrites {
  isDisplayPrimary: boolean;
  previousPrimaryId: string | null;
  publishedPersonIds: string[];
}

/**
 * The writes that make a relationship verified, shared by the teacher's approval (M09) and the
 * review committee's verify decision (M10a, review.ts): the display-primary line, verified and
 * public, both people public. The caller holds the global verify lock and has run the cycle,
 * duplicate and self checks; it writes the event, the audit row and the notices.
 */
export async function markVerified(tx: Transaction, row: RelRow, confirmedByUserId: string, now = new Date()): Promise<VerifiedWrites> {
  // DEFAULT D05: the student's wish decides the primary line; without one, the first confirmed
  // teacher is drawn as it. Visual only: no other teacher is hidden.
  const [current] = await tx
    .select({ id: teachingRelationship.id })
    .from(teachingRelationship)
    .where(
      and(
        eq(teachingRelationship.studentPersonId, row.studentPersonId),
        eq(teachingRelationship.isDisplayPrimary, true),
        inArray(teachingRelationship.status, [...PUBLIC_RELATIONSHIP_STATUSES]),
      ),
    );
  const primary = row.prefersDisplayPrimary || !current;
  if (primary && current) await tx.update(teachingRelationship).set({ isDisplayPrimary: false, updatedAt: now }).where(eq(teachingRelationship.id, current.id));
  await tx
    .update(teachingRelationship)
    .set({ status: 'verified', visibility: 'public', isDisplayPrimary: primary, confirmedByUserId, confirmedAt: now, statusReason: null, updatedAt: now })
    .where(eq(teachingRelationship.id, row.id));
  // Both people become public (plan §6.2) where the two publication rules allow it (publication.ts):
  // DEFAULT D03 (owner decision 2026-11-14): a person with an account is published only while the
  // account's latest publication consent is a grant (no record counts as "no"); and a person whose
  // life status is unknown is treated as living and never published, until a reviewer has
  // established that they have died (review.ts). The link itself is verified either way: when an
  // end stays private the link stays confirmed and shows on the dashboards of the people involved,
  // and becomes public when both ends are (the member turns on "Show my profile publicly").
  // A profile staff took down stays hidden until staff restore it (review 2026-11, takedown.ts);
  // what the approval would have made of it is kept in taken_down_visibility, so the restore gives
  // it back (the restore itself checks the rules again).
  const publishedPersonIds = await publishPeople(tx, [row.teacherPersonId, row.studentPersonId]);
  return { isDisplayPrimary: primary, previousPrimaryId: primary && current ? current.id : null, publishedPersonIds };
}

/** The writes of an approval, inside the transaction that holds both locks. Returns the cache tags. */
async function applyApproval(tx: Transaction, p: Principal, row: RelRow, key: string, meta: RequestMeta): Promise<string[]> {
  const verified = await markVerified(tx, row, p.user.id);
  // DEFAULT D03: tell both people the truth about the link (publication.ts): confirmed, and public
  // only when both ends are.
  const shown = await bothPublic(tx, row.teacherPersonId, row.studentPersonId);
  const eventId = await recordEvent(tx, { relationshipId: row.id, from: 'pending_teacher', to: 'verified', actor: p, role: 'teacher', key });
  await writeAudit(tx, {
    action: 'relationship.approve',
    actorUserId: p.user.id,
    actorRole: p.user.role,
    subjectType: 'teaching_relationship',
    subjectId: row.id,
    before: { status: 'pending_teacher', visibility: row.visibility, isDisplayPrimary: row.isDisplayPrimary },
    after: { status: 'verified', visibility: 'public', ...verified, shown, lineageId: row.lineageId },
    requestId: meta.requestId,
    ipHmac: meta.ipHmac,
  });
  const teacher = await accountOf(tx, row.teacherPersonId);
  if (teacher) await markRequestRead(tx, teacher.id, row.id);
  const student = await accountOf(tx, row.studentPersonId);
  const teacherNames = await namesFor(tx, row.teacherPersonId);
  const studentNames = await namesFor(tx, row.studentPersonId);
  for (const [side, account, other, own] of [
    ['student', student, teacherNames, studentNames],
    ['teacher', teacher, studentNames, teacherNames],
  ] as const) {
    if (!account) continue;
    await notify(tx, account.id, 'relationship.approved', { relationshipId: row.id, role: side, ...(shown ? {} : { shown: false }) }, {
      // No e-mail without the other person's name.
      ...(other.length > 0
        ? {
            email: {
              template: 'relationship-approved',
              idempotencyKey: `relationship-approved:${eventId}:${side}`,
              data: {
                role: side,
                otherNames: [...other],
                lineageName: row.lineageName,
                url: url(side === 'student' ? '/dashboard/teachers' : '/dashboard/students/requests'),
                ...(own.length > 0 ? { recipientNames: [...own] } : {}),
                ...(shown ? {} : { shown: false }),
              },
            },
          }
        : {}),
    });
  }
  // The derived lineage_membership, from the worker (plan §6.3, §6.4), which then drops only that
  // data's cache: the public tags of this change are dropped by the procedure after the commit.
  await enqueue(tx, QUEUE.lineageRecompute, { lineageIds: [row.lineageId] });
  return publicTags(tx, row);
}

// --- reject ------------------------------------------------------------------------------------

/**
 * relationships.reject: the teacher declines the request with one of the neutral reasons
 * (src/server/templates/relationships.ts). The student gets a notification with the reason and a
 * link to correct the request and send it again, and an e-mail. Nothing public changes.
 */
export async function rejectRelationship(principal: Principal | null, raw: z.input<typeof rejectInput>, meta: RequestMeta): Promise<RelationshipResult> {
  const p = requireUser(principal);
  const parsed = rejectInput.safeParse(raw);
  if (!parsed.success) throw fieldErrors(parsed.error);
  const input = parsed.data;
  const db = getDb();
  const viewer = await viewerOf(db, p);
  try {
    const outcome = await db.transaction(async (tx) => {
      const row = await rowById(tx, input.relationshipId, true);
      if (!row) throw notFound();
      authorize(row, viewer, 'reject');
      const replay = await replayFor(tx, p, input.idempotencyKey, row.id, { to: 'rejected' });
      if (replay) return replay;
      if (row.status !== 'pending_teacher') throw notWaiting(row.status);
      const now = new Date();
      await tx.update(teachingRelationship).set({ status: 'rejected', statusReason: input.reason, updatedAt: now }).where(eq(teachingRelationship.id, row.id));
      const eventId = await recordEvent(tx, { relationshipId: row.id, from: 'pending_teacher', to: 'rejected', actor: p, role: 'teacher', reason: input.reason, key: input.idempotencyKey });
      await writeAudit(tx, {
        action: 'relationship.reject',
        actorUserId: p.user.id,
        actorRole: p.user.role,
        subjectType: 'teaching_relationship',
        subjectId: row.id,
        before: { status: 'pending_teacher' },
        after: { status: 'rejected' },
        reason: input.reason,
        requestId: meta.requestId,
        ipHmac: meta.ipHmac,
      });
      await markRequestRead(tx, p.user.id, row.id);
      const student = await accountOf(tx, row.studentPersonId);
      if (student) {
        const teacherNames = await namesFor(tx, row.teacherPersonId);
        const studentNames = await namesFor(tx, row.studentPersonId);
        await notify(tx, student.id, 'relationship.rejected', { relationshipId: row.id, reason: input.reason }, {
          // No e-mail without the teacher's name.
          ...(teacherNames.length > 0
            ? {
                email: {
                  template: 'relationship-rejected',
                  idempotencyKey: `relationship-rejected:${eventId}`,
                  data: {
                    teacherNames,
                    reason: rejectionReasonText(input.reason),
                    lineageName: row.lineageName,
                    // The form, filled in with the request as it was sent (the notification links there too).
                    url: url(`/dashboard/teachers/new?resubmit=${row.id}`),
                    ...(studentNames.length > 0 ? { recipientNames: studentNames } : {}),
                  },
                },
              }
            : {}),
        });
      }
      return { id: row.id, replayed: false };
    });
    return { relationship: await viewOf(db, outcome.id, viewer), replayed: outcome.replayed };
  } catch (error) {
    if (isKeyConflict(error)) throw keyReused();
    throw error;
  }
}

// --- withdraw ----------------------------------------------------------------------------------

/**
 * relationships.withdraw: the student takes back a request that waits or was declined. Nothing
 * public changes. M10a: a historical claim under review is withdrawn the same way; its open case is
 * closed (dismissed) and its reviewer told. The evidence stays with the closed case.
 */
export async function withdrawRelationship(principal: Principal | null, raw: z.input<typeof relationshipActionInput>, meta: RequestMeta): Promise<RelationshipResult> {
  const p = requireUser(principal);
  const parsed = relationshipActionInput.safeParse(raw);
  if (!parsed.success) throw fieldErrors(parsed.error);
  const input = parsed.data;
  const db = getDb();
  const viewer = await viewerOf(db, p);
  try {
    const outcome = await db.transaction(async (tx) => {
      const row = await rowById(tx, input.relationshipId, true);
      if (!row) throw notFound();
      authorize(row, viewer, 'withdraw');
      const replay = await replayFor(tx, p, input.idempotencyKey, row.id, { to: 'withdrawn' });
      if (replay) return replay;
      if (row.status !== 'pending_teacher' && row.status !== 'rejected' && row.status !== 'under_review' && row.status !== 'awaiting_claim') {
        throw new ServiceError('CONFLICT', row.status === 'withdrawn' ? 'This request was withdrawn already.' : 'Only a request that waits or was declined can be withdrawn.');
      }
      const now = new Date();
      await tx.update(teachingRelationship).set({ status: 'withdrawn', updatedAt: now }).where(eq(teachingRelationship.id, row.id));
      // M10a: an open historical claim closes with it. M10b: so does an invited teacher's open
      // profile claim (its claimant is told), and an invitation not used yet stops working.
      // The cases are read (and locked, after the relationship) before the update, so the history
      // keeps the status each one was closed from.
      const closed =
        row.status === 'under_review' || row.status === 'awaiting_claim'
          ? await tx
              .select({ id: reviewCase.id, kind: reviewCase.kind, status: reviewCase.status, assignedTo: reviewCase.assignedToUserId, openedBy: reviewCase.openedByUserId })
              .from(reviewCase)
              .where(and(eq(reviewCase.relationshipId, row.id), inArray(reviewCase.status, [...OPEN_REVIEW_CASE_STATUSES])))
              .for('update')
          : [];
      if (closed.length > 0) {
        await tx
          .update(reviewCase)
          .set({ status: 'dismissed', resolutionReason: 'Withdrawn by the claimant.', resolvedAt: now, updatedAt: now })
          .where(inArray(reviewCase.id, closed.map((c) => c.id)));
      }
      for (const c of closed) {
        if (c.assignedTo) await notify(tx, c.assignedTo, 'review.updated', { caseId: c.id, change: 'withdrawn' });
        if (c.kind === 'person_claim') {
          await tx.update(personClaim).set({ status: 'withdrawn', decidedAt: now, updatedAt: now }).where(and(eq(personClaim.reviewCaseId, c.id), eq(personClaim.status, 'pending')));
          await tx.insert(reviewEvent).values({ reviewCaseId: c.id, action: 'withdraw', fromStatus: c.status, toStatus: 'dismissed', actorUserId: p.user.id, actorRole: p.user.role });
          if (c.openedBy) await notify(tx, c.openedBy, 'claim.decided', { caseId: c.id, decision: 'closed' });
        }
      }
      const revoked =
        row.status === 'awaiting_claim'
          ? await tx
              .update(invitation)
              .set({ status: 'revoked', updatedAt: now })
              .where(and(eq(invitation.relationshipId, row.id), eq(invitation.status, 'pending')))
              .returning({ id: invitation.id })
          : [];
      await recordEvent(tx, { relationshipId: row.id, from: row.status, to: 'withdrawn', actor: p, role: 'student', key: input.idempotencyKey });
      await writeAudit(tx, {
        action: 'relationship.withdraw',
        actorUserId: p.user.id,
        actorRole: p.user.role,
        subjectType: 'teaching_relationship',
        subjectId: row.id,
        before: { status: row.status },
        after: {
          status: 'withdrawn',
          ...(closed.length > 0 ? { dismissedCaseIds: closed.map((c) => c.id) } : {}),
          ...(revoked.length > 0 ? { revokedInvitationIds: revoked.map((i) => i.id) } : {}),
        },
        requestId: meta.requestId,
        ipHmac: meta.ipHmac,
      });
      return { id: row.id, replayed: false };
    });
    return { relationship: await viewOf(db, outcome.id, viewer), replayed: outcome.replayed };
  } catch (error) {
    if (isKeyConflict(error)) throw keyReused();
    throw error;
  }
}

// --- remind (role replay 2026-11-25, P2-1, ADR 0060) ---------------------------------------------

const DAY_MS = 86_400_000;
const reminderKeyPrefix = (relationshipId: string) => `relationship.reminder:${relationshipId}:`;

/** The newest reminder of each waiting request, read from the teacher's notices (their dedupe keys). */
async function remindersOf(db: Executor, rows: RelRow[]): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  if (rows.length === 0) return out;
  const found = await db
    .select({ key: notification.dedupeKey, createdAt: notification.createdAt })
    .from(notification)
    .innerJoin(person, eq(person.claimedByUserId, notification.userId))
    .where(
      and(
        inArray(person.id, [...new Set(rows.map((r) => r.teacherPersonId))]),
        eq(notification.template, 'relationship.reminder'),
        sql`${notification.dedupeKey} LIKE 'relationship.reminder:%'`,
      ),
    );
  for (const row of rows) {
    const prefix = reminderKeyPrefix(row.id);
    for (const f of found) {
      if (!f.key?.startsWith(prefix)) continue;
      const last = out.get(row.id);
      if (!last || f.createdAt > last) out.set(row.id, f.createdAt);
    }
  }
  return out;
}

/** When the next reminder can go: 14 days after the later of the (last) sending and the last reminder. */
function reminderFrom(row: Pick<RelRow, 'updatedAt'>, last: Date | null): Date {
  const base = last && last > row.updatedAt ? last : row.updatedAt;
  return new Date(base.getTime() + REMINDER_INTERVAL_DAYS * DAY_MS);
}

/**
 * relationships.remind: the student of a request that has waited at least 14 days sends its teacher
 * a plain reminder (a notice and the generic notice e-mail), at most once every 14 days. Nothing
 * else changes: the request keeps its status, and the teacher still decides alone.
 */
export async function remindRelationship(principal: Principal | null, raw: z.input<typeof relationshipActionInput>, meta: RequestMeta): Promise<RelationshipResult> {
  const p = requireUser(principal);
  const parsed = relationshipActionInput.safeParse(raw);
  if (!parsed.success) throw fieldErrors(parsed.error);
  const input = parsed.data;
  const db = getDb();
  const viewer = await viewerOf(db, p);
  const outcome = await db.transaction(async (tx) => {
    // Locked, so two reminders sent at once cannot both pass the 14-day check.
    const row = await rowById(tx, input.relationshipId, true);
    if (!row) throw notFound();
    authorize(row, viewer, 'remind');
    const key = `${reminderKeyPrefix(row.id)}${input.idempotencyKey}`;
    const [teacher] = await tx.select({ userId: person.claimedByUserId }).from(person).where(eq(person.id, row.teacherPersonId));
    const replayed = teacher?.userId
      ? await tx.select({ id: notification.id }).from(notification).where(and(eq(notification.userId, teacher.userId), eq(notification.dedupeKey, key)))
      : [];
    if (replayed.length > 0) return { id: row.id, replayed: true };
    if (row.status !== 'pending_teacher') throw new ServiceError('CONFLICT', 'Only a request that waits for the teacher can be sent as a reminder.');
    const from = reminderFrom(row, (await remindersOf(tx, [row])).get(row.id) ?? null);
    if (from.getTime() > Date.now()) {
      throw new ServiceError('CONFLICT', `You can send a reminder from ${formatReminderDay(from)}. A reminder goes at most once every ${REMINDER_INTERVAL_DAYS} days.`);
    }
    if (!teacher?.userId) throw new ServiceError('CONFLICT', 'This teacher has no account, so a reminder cannot reach them.');
    const days = Math.floor((Date.now() - row.updatedAt.getTime()) / DAY_MS);
    await notify(tx, teacher.userId, 'relationship.reminder', { relationshipId: row.id, lineageName: row.lineageName, days }, { key });
    await writeAudit(tx, {
      action: 'relationship.remind',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      subjectType: 'teaching_relationship',
      subjectId: row.id,
      before: { status: row.status },
      after: { status: row.status, reminded: true },
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
    });
    return { id: row.id, replayed: false };
  });
  return { relationship: await viewOf(db, outcome.id, viewer), replayed: outcome.replayed };
}

const formatReminderDay = (date: Date) => date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

// --- resubmit ----------------------------------------------------------------------------------

/**
 * relationships.resubmit: the student corrects a declined request (periods, lineage, the display
 * wish) and sends it again: pending_teacher once more, involved_only, and the teacher is told.
 */
export async function resubmitRelationship(principal: Principal | null, raw: z.input<typeof resubmitInput>, meta: RequestMeta): Promise<RelationshipResult> {
  const p = requireUser(principal);
  const parsed = resubmitInput.safeParse(raw);
  if (!parsed.success) throw await withFormChecks(fieldErrors(parsed.error), raw);
  const input = parsed.data;
  const db = getDb();
  const viewer = await viewerOf(db, p);
  try {
    const outcome = await db.transaction(async (tx) => {
      // The student's request lock first, as in requestTeacher (the same order: no deadlock), so the
      // pending cap holds against a new request sent at the same time.
      if (viewer.personId) await lockStudentRequests(tx, viewer.personId);
      const row = await rowById(tx, input.relationshipId, true);
      if (!row) throw notFound();
      authorize(row, viewer, 'resubmit');
      const replay = await replayFor(tx, p, input.idempotencyKey, row.id, { to: 'pending_teacher', reason: 'resubmitted' });
      if (replay) return replay;
      if (row.status !== 'rejected') throw new ServiceError('CONFLICT', 'Only a declined request can be corrected and sent again.');
      if (row.verificationPath !== 'teacher_approval') {
        throw new ServiceError('CONFLICT', 'A historical claim the reviewers refused is not corrected: send a new claim with more evidence.');
      }
      await checkPendingCap(tx, row.studentPersonId);
      await checkRequestWindow(tx, p.user.id, row.teacherPersonId);
      // The teacher must still be able to answer, as for a new request (M09 review, code-4): a
      // removed profile, one without an account or a historical person would leave it waiting forever.
      const teacherError = await teacherRefusal(tx, row.teacherPersonId, row.studentPersonId, { mustBePublic: false });
      // Left out: the request keeps its lineage. null: the teacher's own, as for a request (the
      // form's "The teacher's own lineage"). An id: that lineage.
      const asked = input.lineageId === undefined ? row.lineageId : input.lineageId;
      const { lineageId, fields: lineageFields } = await checkLineage(tx, asked, teacherError ? null : row.teacherPersonId);
      const { rows, fields: periodFields } = await checkPeriods(tx, input.periods);
      // Every field error at once, as for a request (M09 review, screens-4).
      const fields = { ...(teacherError ? { teacherId: teacherError } : {}), ...lineageFields, ...periodFields };
      if (Object.keys(fields).length > 0 || !lineageId) throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', fields);
      if (await closesCycle(tx, row.teacherPersonId, row.studentPersonId)) throw new ServiceError('CONFLICT', CYCLE_MESSAGE);
      await tx
        .update(teachingRelationship)
        .set({
          status: 'pending_teacher',
          lineageId,
          prefersDisplayPrimary: input.displayPrimary,
          statusReason: null,
          ...(input.note === undefined ? {} : { requestNote: noteOf(input.note) }),
          updatedAt: new Date(),
        })
        .where(eq(teachingRelationship.id, row.id));
      await writePeriods(tx, row.id, rows);
      const eventId = await recordEvent(tx, { relationshipId: row.id, from: 'rejected', to: 'pending_teacher', actor: p, role: 'student', reason: 'resubmitted', key: input.idempotencyKey });
      await writeAudit(tx, {
        action: 'relationship.resubmit',
        actorUserId: p.user.id,
        actorRole: p.user.role,
        subjectType: 'teaching_relationship',
        subjectId: row.id,
        before: { status: 'rejected', lineageId: row.lineageId, reason: row.statusReason },
        after: { status: 'pending_teacher', lineageId, periods: periodShape(rows), prefersDisplayPrimary: input.displayPrimary },
        requestId: meta.requestId,
        ipHmac: meta.ipHmac,
      });
      const [l] = await tx.select({ name: lineage.name }).from(lineage).where(eq(lineage.id, lineageId));
      await tellTeacher(tx, { id: row.id, teacherPersonId: row.teacherPersonId, studentPersonId: row.studentPersonId, lineageName: l!.name }, rows, eventId, true, true);
      return { id: row.id, replayed: false };
    });
    return { relationship: await viewOf(db, outcome.id, viewer), replayed: outcome.replayed };
  } catch (error) {
    if (isActiveConflict(error)) throw new ServiceError('CONFLICT', DUPLICATE_MESSAGE);
    if (isKeyConflict(error)) throw keyReused();
    throw error;
  }
}

// --- end ---------------------------------------------------------------------------------------

/**
 * relationships.end: the student or the teacher marks the training as ended. Every ongoing period
 * gets the end date (at the coarser of its own precision and the end's); the relationship stays
 * verified and public, and reads as historical. Never deleted (plan §6.7). The other side is told.
 */
export async function endRelationship(principal: Principal | null, raw: z.input<typeof endInput>, meta: RequestMeta): Promise<RelationshipResult> {
  const p = requireUser(principal);
  const parsed = endInput.safeParse(raw);
  if (!parsed.success) throw fieldErrors(parsed.error);
  const input = parsed.data;
  const ended = parsePartialDate(input.endedOn);
  const today = todayUtc();
  if (!ended) throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', { endedOn: 'Write the end as a year (2021), a month (2021-06) or a date (2021-06-30).' });
  // As for a period's start (checkPeriods): no training date before EARLIEST_TRAINING_YEAR, also
  // when the period has no recorded start to compare with (M09 review, code-6).
  if (Number(ended.firstDay.slice(0, 4)) < EARLIEST_TRAINING_YEAR) {
    throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', { endedOn: `The end can't be before ${EARLIEST_TRAINING_YEAR}.` });
  }
  if (ended.firstDay > today) throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', { endedOn: "The end can't be in the future." });
  const db = getDb();
  const viewer = await viewerOf(db, p);
  try {
    const outcome = await db.transaction(async (tx) => {
      const row = await rowById(tx, input.relationshipId, true);
      if (!row) throw notFound();
      const role = authorize(row, viewer, 'end');
      const replay = await replayFor(tx, p, input.idempotencyKey, row.id, { to: row.status, reason: 'training_ended' });
      if (replay) return { ...replay, tags: [] as string[] };
      if (row.status !== 'verified' && row.status !== 'in_arbitration') throw new ServiceError('CONFLICT', 'Only a confirmed link can be marked as ended.');
      const periods = await tx
        .select({ id: trainingPeriod.id, startsOn: trainingPeriod.startsOn, precision: trainingPeriod.precision, ongoing: trainingPeriod.ongoing })
        .from(trainingPeriod)
        .where(eq(trainingPeriod.relationshipId, row.id));
      const ongoing = periods.filter((x) => x.ongoing);
      if (periods.length > 0 && ongoing.length === 0) throw new ServiceError('CONFLICT', 'This training is marked as ended already.');
      const now = new Date();
      const changed: { precision: Precision; endYear: string }[] = [];
      for (const period of ongoing) {
        const own = period.precision === 'unknown' ? ended.precision : coarser(period.precision, ended.precision);
        const end = atPrecision(ended, own);
        const start = period.startsOn && period.precision !== 'unknown' ? atPrecision(parsePartialDate(toPrefix(period.startsOn, period.precision))!, own) : null;
        if (start && end.firstDay < start.firstDay) {
          throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', { endedOn: `The end can't be before the start (${formatPartialDate(start.prefix)}).` });
        }
        await tx
          .update(trainingPeriod)
          .set({ ongoing: false, endsOn: end.firstDay, startsOn: start?.firstDay ?? null, precision: own, updatedAt: now })
          .where(eq(trainingPeriod.id, period.id));
        changed.push({ precision: own, endYear: end.firstDay.slice(0, 4) });
      }
      // A link recorded without periods gets one that ends then (start not recorded).
      if (periods.length === 0) {
        await tx.insert(trainingPeriod).values({ relationshipId: row.id, startsOn: null, endsOn: ended.firstDay, precision: ended.precision, ongoing: false, sortOrder: 0 });
        changed.push({ precision: ended.precision, endYear: ended.firstDay.slice(0, 4) });
      }
      await tx.update(teachingRelationship).set({ updatedAt: now }).where(eq(teachingRelationship.id, row.id));
      await recordEvent(tx, { relationshipId: row.id, from: row.status, to: row.status, actor: p, role, reason: 'training_ended', key: input.idempotencyKey });
      await writeAudit(tx, {
        action: 'relationship.end',
        actorUserId: p.user.id,
        actorRole: p.user.role,
        subjectType: 'teaching_relationship',
        subjectId: row.id,
        before: { status: row.status, ongoingPeriods: ongoing.length },
        after: { status: row.status, ended: changed },
        reason: 'training_ended',
        requestId: meta.requestId,
        ipHmac: meta.ipHmac,
      });
      const other = await accountOf(tx, role === 'teacher' ? row.studentPersonId : row.teacherPersonId);
      // M18: e-mailed too (category teaching), keyed by the event so a resent form tells once.
      if (other) await notify(tx, other.id, 'relationship.ended', { relationshipId: row.id, by: role }, { key: `relationship.ended:${row.id}:${input.idempotencyKey}` });
      return { id: row.id, replayed: false, tags: await publicTags(tx, row) };
    });
    if (outcome.tags.length > 0) invalidatePublic(outcome.tags, 'procedure');
    return { relationship: await viewOf(db, outcome.id, viewer), replayed: outcome.replayed };
  } catch (error) {
    if (isKeyConflict(error)) throw keyReused();
    throw error;
  }
}
