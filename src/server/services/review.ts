// The review queue (milestone M10a, In scope 4 and 5; plan §5.6, §6.6, §6.7). Staff whose session
// proved the second factor (archivist, moderator, administrator) read the open cases, take one,
// ask the claimant for more information and keep internal notes; an archivist or an administrator
// verifies or refuses a historical teacher claim. Every decision is a procedure (review.decide,
// review.assign) that writes a relationship_event and an audit row in one transaction with its
// notices.
//
//   review.list    the queue: filters by kind, status and assignee, sorted, paged (URL state)
//   review.get     one case: the relationship, the evidence (a link and the file's name only for
//                  those who may open it: evidence.ts accessOfFiles), the notes and what this
//                  reviewer may do; a reviewer who is a party to the case reads no internal note
//   review.assign  take a case (any reviewer) or give it to another (an administrator); unassign
//   review.decide  verify | reject (with a reason) | needs_info (with a question for the claimant)
//   review.note    an internal note, for reviewers only
//   archive.get / archive.update
//                  the archival edit (In scope 5, plan §6.6): only an archivist edits a record kept
//                  by the platform or unclaimed, with a required reason and optional evidence (files
//                  they uploaded for the edit, never a claim's); the audit row person.update keeps
//                  `reason` and `evidence_ids`
//
// Who may do what:
//   - a signed-in account without a staff role: 403 (the page shows the explicit denied state);
//     staff without the second factor in this session: SECOND_FACTOR_REQUIRED;
//   - verify and reject: an archivist or an administrator (plan §6.7), on a case assigned to them
//     (an administrator also on any other); needs_info: the assignee or an administrator;
//   - nobody reviews a claim of their own, as the student or the teacher (403), is given one, or
//     reads its internal notes;
//   - the archival edit: an archivist or (M26) an administrator; a moderator gets 403.
// Verify runs in the order of an approval (plan §6.3): the global verify lock, then the rows (the
// relationship before its case, the order withdraw takes them), the cycle, duplicate and self
// checks, then the writes of relationships.ts markVerified. After the commit the public cache of
// both people and their neighbours is dropped and lineage.recompute is queued. Every decision and
// assignment locks the relationship before its case (FOR UPDATE both), so none of them deadlocks
// against another or against a withdrawal.
//
// Account deletion requests (kind deletion_request) stay on /admin and the command line (M07):
// they name an account, so they are not in this queue.
//
// M10b: the queue also holds profile claims of invited teachers, instructor verifications, profile
// reports and relationship disputes. They are taken and decided with the same procedures; each
// kind's decision is review-kinds.ts, its deciders review-core.ts DECIDERS (archivists and
// administrators for claims and instructors, moderators and administrators for disputes and
// reports), and their history is review_event. review.arbitrate (arbitration.ts) opens a dispute.
// The archival record page lists a record's established links, each with "Set in arbitration".
//
// M11: school listings (school_listing) are listed, assigned and noted here and decided by
// school-review.ts (a moderator or an administrator approves or returns them).
//
// M15: organization applications (organization_application) are listed, assigned and noted here
// and decided by organization-review.ts (an archivist or an administrator approves or declines
// them). The organization's applicant and admins are its parties: none of them reviews it.
//
// Logs and audit rows carry ids and codes. A reviewer's reason or note is kept in the case
// (review_case.resolution_reason, review_note), never in a log.

import { and, asc, count, desc, eq, inArray, isNull, ne, or, type SQL, sql } from 'drizzle-orm';
import * as z from 'zod';

import { writeAudit } from '../audit';
import { hasStaff2FA, requireStaff2FA } from '../auth/guards';
import type { Principal, StaffRole } from '../auth/principal';
import { invalidatePublic } from '../cache';
import { getDb } from '../db';
import { authUser, contentReport, evidenceLink, invitation, lineage, livingRecordConsent, person, personBio, personClaim, personName, reviewCase, reviewNote, teachingRelationship } from '../db/schema';
import { LIVING_CONSENT_GIVERS, LIVING_CONSENT_NOTE_MAX, OPEN_REVIEW_CASE_STATUSES, PERSON_ERA_MAX, PUBLIC_RELATIONSHIP_STATUSES, REVIEW_CASE_KINDS, REVIEW_CASE_STATUSES } from '../db/schema/common';
import type { Executor } from '../entitlements/access';
import { enqueue, type Transaction } from '../jobs/outbox';
import { QUEUE } from '../jobs/queues';
import { writePersonKeys } from '../search/store';
import { REPORT_REASON_LABELS, REVIEW_KIND_LABELS, REVIEW_STATUS_LABELS, type ReviewCaseKind, type ReviewCaseStatus } from '../templates/review';
import type { RequestMeta } from './context';
import { peopleRefs, type PersonRef } from './dashboard';
import { ARCHIVAL_EVIDENCE_MESSAGE, type EvidenceFileView, fileView, filesOfCases, filesOfPerson, linkFilesToPerson, openableFiles } from './evidence';
import { pgErrorOf, ServiceError } from './errors';
import { decideSchoolListing, isDecidableListing, lockListing, type SchoolCaseView, schoolCaseView, schoolRowsOf } from './school-review';
import { decideOrganizationApplication, isDecidableApplication, lockApplication, type OrganizationCaseView, organizationCaseView, organizationRowsOf } from './organization-review';
import { cleanName, isJyutping, isLatinName, latinNameRefusal, isPinyin, matchesScript, NAME_MAX_LENGTH, ORIGINAL_SCRIPTS, originalScript } from './names';
import { ARCHIVE_BIO_MAX_LENGTH, neighbourTags } from './profile';
import { decideKind } from './review-kinds';
import { TAKEDOWN_REASON_MAX, TAKEDOWN_ROLES } from './takedown';
import { establishDeceased, proposalFacts, recordRevisionRow } from './stewardship';
import { appealFacts, appealOfCase, decidedBeforeAppeal, lineageReportFacts } from './disputes';
import { decideGovernanceKind, GOVERNANCE_KINDS } from './governance-review';
import { successionFacts } from './succession';
import { type CaseConfirmation, confirmationsOfCase, mayAskTeacher } from './claim-confirmations';
import { decideIdentityReport, identityCaseView, type IdentityCaseView, identityFacts, reportOfCase } from './identity-reports';
import { deletePhotoFiles } from './photos';
import { assignableRoles, caseById, caseColumns, type CaseRow, caseReplayOf, DECIDERS, isCaseKeyConflict, ownSide, partiesOf, recordCaseEvent } from './review-core';
import { queueRecomputeForPerson } from './lineage-membership';
import { ARCHIVE_ALIASES_MAX, ARCHIVE_EDITOR_ONLY, ARCHIVE_EDITOR_ROLES, LIVING_CONSENT_REQUIRED, checkRecordExtras, keptAliasesField, livingBasisRefusal, recordYearField, yearsShowDeath } from './archive-editor';
import { notify } from './notify';
import { bothPublic, publishIfEstablished, UNKNOWN_STATUS_MESSAGE } from './publication';
import {
  accountOf,
  closesCycle,
  CYCLE_MESSAGE,
  idempotencyKey,
  isKeyConflict,
  keyReused,
  markVerified,
  namesFor,
  publicTags,
  recordEvent,
  type RelationshipView,
  type RelRow,
  replayOf,
  rowById,
  url,
  VERIFY_LOCK,
  viewerOf,
  viewOf,
} from './relationships';

/** Cases of one page of the queue. */
export const REVIEW_PAGE_SIZE = 25;
export const REVIEW_TEXT_MAX = 2000;
/** The kinds this queue lists: every kind except account deletion requests (M07, on /admin). */
export const QUEUE_KINDS = REVIEW_CASE_KINDS.filter((k) => k !== 'deletion_request') as Exclude<ReviewCaseKind, 'deletion_request'>[];
/** The roles that verify or refuse a historical claim (plan §6.7); review-core.ts DECIDERS has every kind's. */
const DECIDE_ROLES: readonly StaffRole[] = DECIDERS.historical_claim;
/**
 * The roles that edit archival records (plan §6.6): an archivist and, from M26 (the owner's decision,
 * docs/adr/0034-archive-editor.md), an administrator, the same roles as the archive editor.
 */
const ARCHIVE_ROLES: readonly StaffRole[] = ARCHIVE_EDITOR_ROLES;

const NO_CASE = 'No such case.';
const notFound = () => new ServiceError('NOT_FOUND', NO_CASE);
const isOpen = (status: string) => (OPEN_REVIEW_CASE_STATUSES as readonly string[]).includes(status);

/** Review 2026-11-14: the written reason that establishes a death must cite the evidence. */
export const DECEASED_REASON_MESSAGE = 'Write the reason: cite the evidence that shows the teacher has died. It stays with the case and the audit log.';
const CHOOSE_DECEASED = 'Choose one: the evidence shows that the teacher has died, or you cannot establish this.';

const reviewText = (empty: string) =>
  z
    .string({ error: empty })
    .max(REVIEW_TEXT_MAX * 2, { error: `Use at most ${REVIEW_TEXT_MAX} characters.` })
    .transform((s) => s.normalize('NFC').replace(/\r\n?/g, '\n').trim())
    .refine((s) => s.length > 0, { error: empty })
    .refine((s) => s.length <= REVIEW_TEXT_MAX, { error: `Use at most ${REVIEW_TEXT_MAX} characters.` });

// --- Input -------------------------------------------------------------------------------------

/**
 * Control panel (docs/adr/0035-control-panel.md): the queue's kinds in the groups a reviewer works
 * through, each a saved view of /admin/review with its count. Every queue kind is in one group.
 */
export const REVIEW_GROUPS = {
  // The same groups, keys and labels as the dashboard's (admin-dashboard.ts REVIEW_KIND_GROUPS), so
  // a dashboard figure can open its view with ?group=<key>.
  claims: { label: 'Historical and profile claims', kinds: ['historical_claim', 'person_claim'] },
  instructors: { label: 'Instructor checks', kinds: ['instructor_verification'] },
  schools: { label: 'School listings', kinds: ['school_listing'] },
  organizations: { label: 'Organizations', kinds: ['organization_application'] },
  records: { label: 'Record proposals', kinds: ['record_proposal'] },
  disputes: { label: 'Disputes, reports and appeals', kinds: ['relationship_dispute', 'profile_report', 'identity_report', 'lineage_report', 'decision_appeal', 'succession_request'] },
} as const satisfies Record<string, { label: string; kinds: readonly Exclude<ReviewCaseKind, 'deletion_request'>[] }>;
export type ReviewGroup = keyof typeof REVIEW_GROUPS;
const REVIEW_GROUP_KEYS = Object.keys(REVIEW_GROUPS) as [ReviewGroup, ...ReviewGroup[]];
/** How long a case has waited, at least (`any`: no limit); "over 3 days" is the queue's late mark. */
export const REVIEW_AGES = { any: 0, '1d': 1, '3d': 3, '7d': 7 } as const;
export const REVIEW_LATE_DAYS = 3;

export const reviewListInput = z.object({
  kind: z.enum(QUEUE_KINDS as [string, ...string[]]).nullish(),
  /** A group of kinds (REVIEW_GROUPS); with `kind`, both apply. */
  group: z.enum(REVIEW_GROUP_KEYS).nullish(),
  /** Cases opened at least this many days ago (REVIEW_AGES). */
  age: z.enum(['any', '1d', '3d', '7d']).default('any'),
  /** `waiting`: open, in review or needing information (the default); `all`: every status. */
  status: z.enum(['waiting', 'all', ...REVIEW_CASE_STATUSES]).default('waiting'),
  assigned: z.enum(['any', 'me', 'none']).default('any'),
  /** Role replay 2026-11-25 (P2-11): `me` keeps only the kinds this reviewer's role decides (DECIDERS). */
  decide: z.enum(['any', 'me']).default('any'),
  sort: z.enum(['oldest', 'newest']).default('oldest'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export type ReviewListInput = z.input<typeof reviewListInput>;

export const reviewIdInput = z.object({ id: z.uuid({ error: NO_CASE }) });

export const reviewAssignInput = z.object({
  caseId: z.uuid({ error: NO_CASE }),
  /** The reviewer to give the case to (yourself, or anyone for an administrator); null to unassign. */
  assigneeId: z.uuid({ error: 'Choose a reviewer from the list.' }).nullable(),
  idempotencyKey,
});

export const reviewDecideInput = z
  .object({
    caseId: z.uuid({ error: NO_CASE }),
    decision: z.enum(['verify', 'reject', 'needs_info'], { error: 'Choose a decision.' }),
    /** The reason of a refusal, the question of needs_info; optional for verify. */
    reason: z
      .string()
      .max(REVIEW_TEXT_MAX * 2, { error: `Use at most ${REVIEW_TEXT_MAX} characters.` })
      .transform((s) => s.normalize('NFC').replace(/\r\n?/g, '\n').trim())
      .nullish()
      .transform((s) => (s ? s : null)),
    idempotencyKey,
    /**
     * M11 (school_listing): the version of the listing on the case card the reviewer decides from
     * (review.get: school.version). Required to approve; a listing edited since is refused (CONFLICT).
     */
    schoolVersion: z.string().regex(/^[0-9]{1,20}$/, { error: 'Open the case again and decide from the listing it shows.' }).nullish(),
    /**
     * M15 (organization_application): the version of the application on the case card (review.get:
     * organization.version). Required to approve; an application edited since is refused (CONFLICT).
     */
    organizationVersion: z.string().regex(/^[0-9]{1,20}$/, { error: 'Open the case again and decide from the application it shows.' }).nullish(),
    /**
     * Review 2026-11 (profile_report, verify only): also take the reported profile off the public
     * pages, with the decision's reason as the take-down's reason (takedown.ts). Off unless staff choose it:
     * DEFAULT review-2026-11, "Uphold the report" still only closes the case.
     */
    takeDown: z.boolean().nullish().transform((v) => v === true),
    /** ADR 0089 (identity_report, verify only): also suspend the account that held the profile (decision 5). */
    suspend: z.boolean().nullish().transform((v) => v === true),
    /** ADR 0089 (identity_report, reject only): "could not be settled" rather than "not upheld". */
    unsettled: z.boolean().nullish().transform((v) => v === true),
    /**
     * Review 2026-11-14 (historical_claim, verify only, and only while the teacher's life status is
     * `unknown`): the plain choice the verify panel asks for. `established`: the evidence shows that
     * the teacher has died, with the written `reason` (required) citing it; the record becomes
     * `deceased`. `not_established`: the claim may still be verified, and the record stays hidden
     * (a person whose status is unknown is treated as living). Ignored when the status is known.
     */
    deceased: z.enum(['established', 'not_established'], { error: 'Choose whether the evidence shows that the teacher has died.' }).nullish().transform((v) => v ?? null),
  })
  .superRefine((input, ctx) => {
    if (input.reason && input.reason.length > REVIEW_TEXT_MAX) ctx.addIssue({ code: 'custom', path: ['reason'], message: `Use at most ${REVIEW_TEXT_MAX} characters.` });
    if (!input.reason && input.decision === 'reject') ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Write the reason the claimant will read.' });
    if (!input.reason && input.decision === 'needs_info') ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Write what the claimant should add.' });
    if (input.takeDown && input.decision !== 'verify') ctx.addIssue({ code: 'custom', path: ['takeDown'], message: 'A profile is taken down only when the report is upheld.' });
    if (input.suspend && input.decision !== 'verify') ctx.addIssue({ code: 'custom', path: ['suspend'], message: 'An account is suspended only when the report is upheld.' });
    if (input.unsettled && input.decision !== 'reject') ctx.addIssue({ code: 'custom', path: ['unsettled'], message: 'This choice belongs to not upholding a report.' });
    if (input.deceased && input.decision !== 'verify') ctx.addIssue({ code: 'custom', path: ['deceased'], message: 'This choice belongs to verifying a claim.' });
    if (input.takeDown && !input.reason) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Write the reason the owner will read.' });
    if (input.takeDown && input.reason && input.reason.length > TAKEDOWN_REASON_MAX) {
      ctx.addIssue({ code: 'custom', path: ['reason'], message: `Use at most ${TAKEDOWN_REASON_MAX} characters when the profile is taken down.` });
    }
  });

export const reviewNoteInput = z.object({
  caseId: z.uuid({ error: NO_CASE }),
  body: reviewText('Write the note.'),
  idempotencyKey,
});

// --- Views -------------------------------------------------------------------------------------

/** The words of one decision on the case card: its button, its field and what it did. */
export interface DecisionText {
  label: string;
  pending: string;
  reason: string;
  hint: string;
  optional: boolean;
  done: string;
}

const ASK: DecisionText = {
  label: 'Ask for more information',
  pending: 'Sending…',
  reason: 'Question for the claimant',
  hint: 'Required. The claimant reads it on Your teachers and can add evidence to the claim.',
  optional: false,
  done: 'Your question was sent to the student. The case waits for their answer.',
};

/** The decisions of each kind (M10a: the historical claim; M10b: the others). */
export const DECISION_TEXT: Record<Exclude<ReviewCaseKind, 'deletion_request'>, Record<'verify' | 'reject' | 'needs_info', DecisionText>> = {
  historical_claim: {
    verify: {
      label: 'Verify the claim',
      pending: 'Verifying…',
      reason: 'Note on the decision',
      hint: 'Optional. Kept with the case for the reviewers; the claimant is told the claim was confirmed.',
      optional: true,
      done: 'The claim is verified and the student was told. The link is public once both profiles are public: the student’s when they have chosen to show it, the teacher’s once the record shows that the teacher has died.',
    },
    reject: {
      label: 'Refuse the claim',
      pending: 'Refusing…',
      reason: 'Reason',
      hint: 'Required. The claimant reads it on Your teachers. Neutral and specific: what the evidence does not show.',
      optional: false,
      done: 'The claim is refused. The student was told and can read your reason.',
    },
    needs_info: ASK,
  },
  person_claim: {
    verify: {
      label: 'Approve the claim',
      pending: 'Approving…',
      reason: 'Note on the decision',
      hint: 'Optional. The record becomes the claimant’s profile, and the student’s request waits for their answer. Nothing becomes public.',
      optional: true,
      done: 'The claim is approved. The record is the claimant’s profile now, and the student’s request waits for their answer.',
    },
    reject: {
      label: 'Refuse the claim',
      pending: 'Refusing…',
      reason: 'Reason',
      hint: 'Required. The claimant reads it on their case page. The student may send a new invitation.',
      optional: false,
      done: 'The claim is refused. The claimant was told and can read your reason.',
    },
    needs_info: { ...ASK, hint: 'Required. The claimant reads it on their case page and can add evidence.', done: 'Your question was sent to the claimant. The case waits for their answer.' },
  },
  instructor_verification: {
    verify: {
      label: 'Verify the instructor',
      pending: 'Verifying…',
      reason: 'Note on the decision',
      hint: 'Optional. The profile shows “Instructor” instead of “Instructor (unverified)”.',
      optional: true,
      done: 'The instructor is verified. Their profile and the links they approved say so now.',
    },
    reject: {
      label: 'Refuse the verification',
      pending: 'Refusing…',
      reason: 'Reason',
      hint: 'Required. The Sifu reads it on their instructor page and may send new evidence.',
      optional: false,
      done: 'The verification is refused. The Sifu was told and can read your reason.',
    },
    needs_info: {
      ...ASK,
      reason: 'Question for the Sifu',
      hint: 'Required. The Sifu reads it on their case page and can add evidence.',
      done: 'Your question was sent to the Sifu. The case waits for their answer.',
    },
  },
  relationship_dispute: {
    verify: {
      label: 'Keep the link',
      pending: 'Saving…',
      reason: 'Reason',
      hint: 'Required. Both people read it. The link is verified again and no longer shown as disputed.',
      optional: false,
      done: 'The link is kept: it is verified again, and both people were told your reason.',
    },
    reject: {
      label: 'Revoke the link',
      pending: 'Revoking…',
      reason: 'Reason',
      hint: 'Required. Both people read it. The link leaves the public lineage.',
      optional: false,
      done: 'The link is revoked: it left the public lineage, and both people were told your reason.',
    },
    needs_info: {
      ...ASK,
      reason: 'Question for both people',
      hint: 'Required. Both people read it on their case page and can send evidence.',
      done: 'Your question was sent to both people. The case waits for their answers.',
    },
  },
  profile_report: {
    verify: {
      label: 'Uphold the report',
      pending: 'Saving…',
      reason: 'Note on the decision',
      hint: 'Optional, for the reviewers. Nothing is hidden unless you tick the box below; you can also correct the record with the archival edit, or take it down later from its record page.',
      optional: true,
      done: 'The report is upheld. Correct the record with the archival edit where needed.',
    },
    reject: {
      label: 'Dismiss the report',
      pending: 'Saving…',
      reason: 'Reason',
      hint: 'Required, for the reviewers.',
      optional: false,
      done: 'The report is dismissed.',
    },
    needs_info: ASK,
  },
  // M11: the listing review (school-review.ts).
  school_listing: {
    verify: {
      label: 'Approve the listing',
      pending: 'Approving…',
      reason: 'Note on the decision',
      hint: 'Optional. Kept with the case for the reviewers; the Sifu is told the listing was approved.',
      optional: true,
      done: 'The listing is approved. The school is listed, its pin shows while the Sifu holds Professional Sifu, and the Sifu was told.',
    },
    reject: {
      label: 'Return it to draft',
      pending: 'Returning…',
      reason: 'Reason',
      hint: 'Required. The Sifu reads it on the school’s page in the dashboard. Neutral and specific: what to correct.',
      optional: false,
      done: 'The listing is back in draft. The Sifu was told and can read your reason.',
    },
    needs_info: {
      ...ASK,
      reason: 'Question for the Sifu',
      hint: 'Required. The Sifu reads it on the school’s page in the dashboard and sends the listing again.',
      done: 'Your question was sent to the Sifu. The case waits for their answer.',
    },
  },
  // M15: the organization application review (organization-review.ts).
  organization_application: {
    verify: {
      label: 'Approve the organization',
      pending: 'Approving…',
      reason: 'Note on the decision',
      hint: 'Optional. Kept with the case for the reviewers. Approval puts the organization’s page online; it gives no plan and verifies no teacher or relationship.',
      optional: true,
      done: 'The organization is approved. Its public page is online and its admins were told. Its plan is separate: an administrator gives it in Organizations.',
    },
    reject: {
      label: 'Decline the application',
      pending: 'Declining…',
      reason: 'Reason',
      hint: 'Required. The applicant reads it on the organization’s page in their dashboard. Neutral and specific: what the application does not show.',
      optional: false,
      done: 'The application is declined. The applicant was told and can read your reason.',
    },
    needs_info: {
      ...ASK,
      reason: 'Question for the applicant',
      hint: 'Required. The applicant reads it on their case page, can answer and add documents, and can edit the application.',
      done: 'Your question was sent to the applicant. The case waits for their answer.',
    },
  },
  // M25: governance (governance-review.ts).
  succession_request: {
    verify: {
      label: 'Approve the succession',
      pending: 'Approving…',
      reason: 'Reason',
      hint: 'Required. The successor and the owner read it. The owner’s school listings and organization administration pass to the successor; the owner’s record, life status and relationships do not change.',
      optional: false,
      done: 'The succession is approved. The administration passed to the successor; the owner’s record is unchanged, and both were told.',
    },
    reject: {
      label: 'Refuse the succession',
      pending: 'Refusing…',
      reason: 'Reason',
      hint: 'Required. The successor and the owner read it. Nothing changes.',
      optional: false,
      done: 'The succession request is refused. Nothing changed; both were told.',
    },
    needs_info: { ...ASK, reason: 'Question for the successor', hint: 'Required. The successor reads it on their case page and can add evidence.', done: 'Your question was sent to the successor.' },
  },
  lineage_report: {
    verify: {
      label: 'Uphold: open arbitration',
      pending: 'Saving…',
      reason: 'Reason',
      hint: 'Required. The reporter reads it, and both people of the relationship read it with the arbitration. They are not told who reported.',
      optional: false,
      done: 'The report is upheld: the relationship is in arbitration, and both people are asked for evidence.',
    },
    reject: {
      label: 'Not upheld',
      pending: 'Saving…',
      reason: 'Reason',
      hint: 'Required. The reporter reads it. The relationship stays as it is, and the report counts against no one.',
      optional: false,
      done: 'The report is not upheld. Nothing changed, and the reporter was told your reason.',
    },
    needs_info: { ...ASK, reason: 'Question for the reporter', hint: 'Required. The reporter reads it on their case page and can add evidence.', done: 'Your question was sent to the reporter.' },
  },
  decision_appeal: {
    verify: {
      label: 'Uphold: reopen the decision',
      pending: 'Saving…',
      reason: 'Reason',
      hint: 'Required. The appellant reads it. The appealed case is reopened for a new decision by someone other than its first decider.',
      optional: false,
      done: 'The appeal is upheld: the appealed case is open again for a new decision.',
    },
    reject: {
      label: 'Reject the appeal',
      pending: 'Saving…',
      reason: 'Reason',
      hint: 'Required. The appellant reads it. The decision stands.',
      optional: false,
      done: 'The appeal is rejected. The decision stands, and the appellant was told your reason.',
    },
    needs_info: { ...ASK, reason: 'Question for the appellant', hint: 'Required. The appellant reads it on their case page.', done: 'Your question was sent to the appellant.' },
  },
  record_proposal: {
    verify: {
      label: 'Apply the change',
      pending: 'Applying…',
      reason: 'Reason',
      hint: 'Required. Kept in the record’s change history; the proposer reads it.',
      optional: false,
      done: 'The change is applied to the shared record and is in its change history.',
    },
    reject: {
      label: 'Do not apply',
      pending: 'Saving…',
      reason: 'Reason',
      hint: 'Required. The proposer reads it. The record stays as it is.',
      optional: false,
      done: 'The proposal is not applied. The proposer was told your reason.',
    },
    needs_info: { ...ASK, reason: 'Question for the proposer', hint: 'Required. The proposer reads it on their case page and can add evidence.', done: 'Your question was sent to the proposer.' },
  },
  // ADR 0089: an impersonation report, decided by an administrator alone (decision 3).
  identity_report: {
    verify: {
      label: 'Uphold the report',
      pending: 'Saving…',
      reason: 'Reason',
      hint: 'Both sides read it. An impostor report moves the profile to the reporter: the students the other account approved go back to pending, and its photos are removed. A duplicate report takes the copy down.',
      optional: true,
      done: 'The report is upheld and both sides were told. What changed is on the case.',
    },
    reject: {
      label: 'Do not uphold it',
      pending: 'Saving…',
      reason: 'Reason',
      hint: 'Required. Both sides read it. The hold on the profile lifts.',
      optional: false,
      done: 'The report is closed, the hold is lifted and both sides were told.',
    },
    needs_info: {
      ...ASK,
      reason: 'Question for both sides',
      hint: 'Required. Both sides read it on their case page and can add proof.',
      done: 'Your question was sent to both sides. The case waits for their answers.',
    },
  },
};

export interface ReviewListRow {
  id: string;
  kind: ReviewCaseKind;
  kindLabel: string;
  status: ReviewCaseStatus;
  statusLabel: string;
  openedAt: string;
  updatedAt: string;
  assignee: 'me' | 'other' | null;
  /** The people of a relationship case (teacher and student), null for another kind. */
  teacher: PersonRef | null;
  student: PersonRef | null;
  /**
   * M10b: the profile a case without a relationship is about (the instructor of an instructor
   * verification, the reported profile of a report), null for a relationship case.
   */
  subject: PersonRef | null;
  /** M11: the school of a listing case, null for another kind. */
  school: { name: string; city: string; countryCode: string } | null;
  /** M15: the organization of an application case, null for another kind. */
  organization: { name: string; countryCode: string | null } | null;
  lineageName: string | null;
  files: number;
}

/** The counts of the queue's saved views, under the list's status filter (not its other filters). */
export interface ReviewListCounts {
  all: number;
  mine: number;
  unassigned: number;
  /** Opened more than REVIEW_LATE_DAYS days ago. */
  late: number;
  /** Role replay 2026-11-25 (P2-11): the cases of the kinds this reviewer's role decides (DECIDERS). */
  decide: number;
  kinds: Record<string, number>;
  groups: { value: ReviewGroup; label: string; count: number }[];
}

export interface ReviewList {
  rows: ReviewListRow[];
  total: number;
  counts: ReviewListCounts;
  /** When the list was read (ISO): the waiting times are measured to it. */
  asOf: string;
  page: number;
  pageSize: number;
  filters: z.output<typeof reviewListInput>;
  kinds: { value: string; label: string }[];
  statuses: { value: string; label: string }[];
}

export interface ReviewNoteView {
  id: string;
  internal: boolean;
  body: string;
  createdAt: string;
  /** Who wrote it: the claimant, this reviewer, or another reviewer (by role). */
  author: 'claimant' | 'you' | 'reviewer';
  authorRole: string | null;
  /** In a dispute, which side of the link a party's note is from (both people are parties there). */
  authorSide: 'teacher' | 'student' | null;
}

export interface ReviewCaseView {
  id: string;
  kind: ReviewCaseKind;
  kindLabel: string;
  status: ReviewCaseStatus;
  statusLabel: string;
  openedAt: string;
  updatedAt: string;
  resolution: 'approved' | 'rejected' | null;
  resolutionReason: string | null;
  resolvedAt: string | null;
  assignee: { me: boolean; role: string | null } | null;
  relationship: RelationshipView | null;
  /** The teacher's record: whether it is new (created with the claim), kept by the platform, public. */
  teacherRecord: { slug: string; kind: string; lifeStatus: string; stewardship: string; visibility: string; createdWithClaim: boolean } | null;
  /** M11: the school of a listing case (never the exact point of a city-only school). */
  school: SchoolCaseView | null;
  /** M15: the organization of an application case. */
  organization: OrganizationCaseView | null;
  files: EvidenceFileView[];
  notes: ReviewNoteView[];
  /**
   * M10b: what a case without a teacher claim is about (the record claimed, the instructor, the
   * reported profile), with the facts the reviewer weighs; null for a historical claim.
   */
  subject: {
    label: string;
    person: PersonRef | null;
    facts: { label: string; value: string }[];
    /**
     * Review 2026-11 (profile_report): whether staff hold the reported profile off the public pages
     * (takedown.ts), why, and whether this reviewer may take it down or restore it from the case.
     */
    takeDown?: { held: boolean; reason: string | null; allowed: boolean };
  } | null;
  /** M10b: the words of the three decisions for this kind (verify, reject, needs_info). */
  decisions: Record<'verify' | 'reject' | 'needs_info', DecisionText>;
  can: { assignSelf: boolean; unassign: boolean; assignOthers: boolean; verify: boolean; reject: boolean; needsInfo: boolean; note: boolean; askTeacher: boolean };
  /**
   * Role replay 2026-11-25 (P3-8, ADR 0067): a profile claim's verified teachers of the record who
   * have an account, and what each was asked and answered. Empty for a party and for other kinds.
   */
  confirmations: CaseConfirmation[];
  /** ADR 0089: an impersonation report's type, hold, vouches, codes and proof per side; null for other kinds and for a side. */
  identity: IdentityCaseView | null;
  /** Why this reviewer may not decide, when they may not (shown on the card). */
  decideNote: string | null;
  /** For an administrator: the reviewers a case can be given to. */
  reviewers: { id: string; label: string }[];
}

// --- review.list -------------------------------------------------------------------------------

/** The queue kinds a staff role decides (review-core.ts DECIDERS). */
function decidableKinds(role: string | null | undefined): ReviewCaseKind[] {
  return QUEUE_KINDS.filter((k) => DECIDERS[k].some((r) => r === role));
}

/** review.list: the queue (any reviewer with the second factor). */
export async function listReviewCases(principal: Principal | null, raw: ReviewListInput = {}): Promise<ReviewList> {
  const p = requireStaff2FA(principal);
  const parsed = reviewListInput.safeParse(raw);
  const filters = parsed.success ? parsed.data : reviewListInput.parse({});
  const db = getDb();
  const where: SQL[] = [ne(reviewCase.kind, 'deletion_request')];
  if (filters.status === 'waiting') where.push(inArray(reviewCase.status, [...OPEN_REVIEW_CASE_STATUSES]));
  else if (filters.status !== 'all') where.push(eq(reviewCase.status, filters.status));
  // The saved views' counts: the status filter only, one grouped read.
  const lateBefore = sql`now() - make_interval(days => ${REVIEW_LATE_DAYS}::int)`;
  const counted = await db
    .select({
      kind: reviewCase.kind,
      all: count(),
      mine: sql<number>`count(*) FILTER (WHERE ${reviewCase.assignedToUserId} = ${p.user.id})::int`,
      unassigned: sql<number>`count(*) FILTER (WHERE ${reviewCase.assignedToUserId} IS NULL)::int`,
      late: sql<number>`count(*) FILTER (WHERE ${reviewCase.createdAt} < ${lateBefore})::int`,
    })
    .from(reviewCase)
    .where(and(...where))
    .groupBy(reviewCase.kind);
  const kindCounts = Object.fromEntries(QUEUE_KINDS.map((k) => [k, 0])) as Record<string, number>;
  const counts: ReviewListCounts = { all: 0, mine: 0, unassigned: 0, late: 0, decide: 0, kinds: kindCounts, groups: [] };
  const decidable = decidableKinds(p.user.role);
  for (const row of counted) {
    kindCounts[row.kind] = row.all;
    counts.all += row.all;
    counts.mine += row.mine;
    counts.unassigned += row.unassigned;
    counts.late += row.late;
    if (decidable.includes(row.kind)) counts.decide += row.all;
  }
  counts.groups = REVIEW_GROUP_KEYS.map((g) => ({ value: g, label: REVIEW_GROUPS[g].label, count: REVIEW_GROUPS[g].kinds.reduce((n, k) => n + (kindCounts[k] ?? 0), 0) }));
  if (filters.kind) where.push(eq(reviewCase.kind, filters.kind as ReviewCaseKind));
  if (filters.group) where.push(inArray(reviewCase.kind, [...REVIEW_GROUPS[filters.group].kinds]));
  if (filters.assigned === 'me') where.push(eq(reviewCase.assignedToUserId, p.user.id));
  else if (filters.assigned === 'none') where.push(isNull(reviewCase.assignedToUserId));
  if (filters.decide === 'me') where.push(decidable.length > 0 ? inArray(reviewCase.kind, decidable) : sql`false`);
  if (filters.age !== 'any') where.push(sql`${reviewCase.createdAt} < now() - make_interval(days => ${REVIEW_AGES[filters.age]}::int)`);
  const condition = and(...where);
  const [{ total } = { total: 0 }] = await db.select({ total: count() }).from(reviewCase).where(condition);
  const order = filters.sort === 'newest' ? [desc(reviewCase.createdAt), desc(reviewCase.id)] : [asc(reviewCase.createdAt), asc(reviewCase.id)];
  const rows = await db
    .select({
      ...caseColumns,
      teacherId: teachingRelationship.teacherPersonId,
      studentId: teachingRelationship.studentPersonId,
      lineageName: sql<string | null>`(SELECT l.name FROM lineage l WHERE l.id = ${teachingRelationship.lineageId})`,
      files: sql<number>`(SELECT count(*)::int FROM evidence_link el JOIN evidence_file ef ON ef.id = el.evidence_file_id AND ef.deleted_at IS NULL WHERE el.review_case_id = ${reviewCase.id})`,
      ownFiles: sql<number>`(SELECT count(*)::int FROM evidence_link el JOIN evidence_file ef ON ef.id = el.evidence_file_id AND ef.deleted_at IS NULL WHERE el.review_case_id = ${reviewCase.id} AND ef.uploaded_by_user_id = ${p.user.id})`,
    })
    .from(reviewCase)
    .leftJoin(teachingRelationship, eq(teachingRelationship.id, reviewCase.relationshipId))
    .where(condition)
    .orderBy(...order)
    .limit(REVIEW_PAGE_SIZE)
    .offset((filters.page - 1) * REVIEW_PAGE_SIZE);
  // A case without a relationship names its profile instead (review_case.person_id).
  const subjectOf = (r: (typeof rows)[number]) => (r.relationshipId === null ? r.personId : null);
  const refs = await peopleRefs([...new Set(rows.flatMap((r) => [r.teacherId, r.studentId, subjectOf(r)]).filter((id): id is string => id !== null))]);
  const refOf = (id: string | null) => (id ? (refs.get(id) ?? null) : null);
  const schools = await schoolRowsOf(db, [...new Set(rows.map((r) => r.schoolId).filter((id): id is string => id !== null))]);
  const organizations = await organizationRowsOf(db, rows.map((r) => r.organizationId).filter((id): id is string => id !== null));
  // A row of a case this reviewer is a party to counts only their own files, as review.get shows
  // them (its party view; the parties as review-core.ts partiesOf names them, read here for the
  // whole page at once from the records this account has claimed).
  const mine = await db.select({ id: person.id, deletedAt: person.deletedAt }).from(person).where(eq(person.claimedByUserId, p.user.id));
  const liveMine = new Set(mine.filter((m) => m.deletedAt === null).map((m) => m.id));
  const anyMine = new Set(mine.map((m) => m.id));
  const partyView = (r: (typeof rows)[number]) =>
    r.kind !== 'historical_claim' &&
    ((r.kind !== 'relationship_dispute' && r.openedByUserId === p.user.id) ||
      (r.teacherId !== null && liveMine.has(r.teacherId)) ||
      (r.studentId !== null && liveMine.has(r.studentId)) ||
      (r.personId !== null && anyMine.has(r.personId)));
  return {
    rows: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      kindLabel: REVIEW_KIND_LABELS[r.kind],
      status: r.status,
      statusLabel: REVIEW_STATUS_LABELS[r.status],
      openedAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      assignee: r.assignedToUserId === null ? null : r.assignedToUserId === p.user.id ? 'me' : 'other',
      teacher: r.teacherId ? (refs.get(r.teacherId) ?? null) : null,
      student: r.studentId ? (refs.get(r.studentId) ?? null) : null,
      subject: refOf(subjectOf(r)),
      school: r.schoolId ? (schools.get(r.schoolId) ?? null) : null,
      organization: r.organizationId ? (organizations.get(r.organizationId) ?? null) : null,
      lineageName: r.lineageName,
      files: partyView(r) ? r.ownFiles : r.files,
    })),
    total,
    counts,
    asOf: new Date().toISOString(),
    page: filters.page,
    pageSize: REVIEW_PAGE_SIZE,
    filters,
    kinds: QUEUE_KINDS.map((k) => ({ value: k, label: REVIEW_KIND_LABELS[k] })),
    statuses: [
      { value: 'waiting', label: 'Waiting for a decision' },
      ...REVIEW_CASE_STATUSES.map((s) => ({ value: s, label: REVIEW_STATUS_LABELS[s] })),
      { value: 'all', label: 'Any status' },
    ],
  };
}

// --- review.get --------------------------------------------------------------------------------

/** ADR 0040: the decisions on a profile claim asked from the profile page, which answers no request. */
const SELF_CLAIM_DECISIONS: ReviewCaseView['decisions'] = {
  ...DECISION_TEXT.person_claim,
  verify: {
    ...DECISION_TEXT.person_claim.verify,
    hint: 'Optional. The record becomes the claimant’s profile and keeps its visibility; they can then edit it and hide it.',
    done: 'The claim is approved. The record is the claimant’s profile now.',
  },
  reject: {
    ...DECISION_TEXT.person_claim.reject,
    hint: 'Required. The claimant reads it on their case page. The record stays as it was.',
  },
};

/** The relationship status each kind is decided in (null: a kind without a relationship). */
const DECIDABLE_IN: Partial<Record<ReviewCaseKind, string>> = {
  historical_claim: 'under_review',
  person_claim: 'awaiting_claim',
  relationship_dispute: 'in_arbitration',
  // ADR 0089: after the moderators' check put the profile on hold (identity_report.status).
  identity_report: 'held',
};

/** Who decides a kind, in the words of the case card. */
const DECIDER_TEXT: Partial<Record<ReviewCaseKind, string>> = {
  historical_claim: 'An archivist or an administrator verifies or refuses a historical claim. You can ask the claimant for more information and add notes.',
  person_claim: 'An archivist or an administrator approves or refuses a profile claim. You can ask the claimant for more information and add notes.',
  instructor_verification: 'An archivist or an administrator verifies an instructor. You can ask for more evidence and add notes.',
  relationship_dispute: 'A moderator or an administrator decides a dispute. You can add notes.',
  profile_report: 'A moderator or an administrator upholds or dismisses a report. You can add notes.',
  school_listing: 'A moderator or an administrator approves or returns a school listing. You can ask the Sifu for more information and add notes.',
  organization_application: 'An archivist or an administrator approves or declines an organization’s application. You can ask the applicant for more information and add notes.',
  succession_request: 'An administrator approves or refuses a succession request. You can add notes.',
  lineage_report: 'A moderator or an administrator upholds a lineage dispute report or does not. You can add notes.',
  decision_appeal: 'The deciders of the appealed kind, other than its first decider, decide an appeal. You can add notes.',
  record_proposal: 'An archivist applies a proposed change to a shared record or does not. You can ask the proposer for more information and add notes.',
  identity_report: 'An administrator decides an impersonation report. A moderator or an administrator makes the first check. You can add notes.',
};

/** What this reviewer may do on a case, and why not. `subjectStatus`: the relationship's, or the listed school's (M11). */
function abilities(p: Principal, c: CaseRow, subjectStatus: string | null, own: boolean) {
  const admin = hasStaff2FA(p, ['admin']);
  const kind = c.kind as Exclude<ReviewCaseKind, 'deletion_request'>;
  const decider = hasStaff2FA(p, DECIDERS[kind] ?? ['admin']);
  const mine = c.assignedToUserId === p.user.id;
  const open = isOpen(c.status);
  const listing = kind === 'school_listing';
  const application = kind === 'organization_application';
  // A profile claim asked from the profile page (ADR 0040) answers no relationship.
  const needed = kind === 'person_claim' && c.relationshipId === null ? undefined : DECIDABLE_IN[kind];
  // M11: a new listing (pending_review), or a listed school whose edit reopened the review (active).
  // M15: an application while its organization waits for review.
  const decidable = listing ? isDecidableListing(subjectStatus) : application ? isDecidableApplication(subjectStatus) : needed === undefined || subjectStatus === needed;
  const may = !own && open;
  // A dispute or a report is taken only by its deciders (review-core.ts ASSIGNED_TO_DECIDERS).
  const takes = hasStaff2FA(p, assignableRoles(kind));
  const decideNote = own
    ? listing
      ? 'This listing is yours: another reviewer decides it.'
      : application
        ? 'This organization is yours: another reviewer decides its application.'
        : 'This case is about you: another reviewer decides it.'
    : !open
      ? null
      : !decider
        ? (DECIDER_TEXT[kind] ?? null)
        : !mine && !admin
          ? listing
            ? 'Assign the case to yourself to decide it.'
            : 'Assign the case to yourself to decide it and to open the evidence.'
          : null;
  return {
    can: {
      assignSelf: may && !mine && takes,
      unassign: may && c.assignedToUserId !== null && (mine || admin),
      assignOthers: may && admin,
      verify: may && decidable && decider && (mine || admin),
      reject: may && decidable && decider && (mine || admin),
      // A report is upheld or dismissed; a dispute's parties are asked by its deciders.
      needsInfo: may && decidable && kind !== 'profile_report' && (mine || admin) && ((kind !== 'relationship_dispute' && kind !== 'identity_report') || decider),
      note: !own,
    },
    decideNote,
  };
}

/** review.get: one case, for any reviewer with the second factor. */
export async function getReviewCase(principal: Principal | null, raw: z.input<typeof reviewIdInput>): Promise<ReviewCaseView> {
  const p = requireStaff2FA(principal);
  const parsed = reviewIdInput.safeParse(raw);
  if (!parsed.success) throw notFound();
  const db = getDb();
  const c = await caseById(db, parsed.data.id);
  if (!c) throw notFound();
  const viewer = await viewerOf(db, p);
  const relationship = c.relationshipId ? await viewOf(db, c.relationshipId, { ...viewer, reviewer: true }).catch(() => null) : null;
  const parties = await partiesOf(db, c);
  const own = parties.has(p.user.id);
  // A member of staff who is a party to an M10b case reads no more than the same party without a
  // staff role (M10b review, security-3; the conflict-of-interest rule of M10a, review-core.ts
  // partiesOf): their own files and replies and the reviewers' public notes, never another party's
  // (a dispute's other side, DEFAULT D19; the claimant's note to the reviewers for the student of a
  // claimed relationship). A historical claim keeps the M10a rule: its teacher reads the claimant's
  // note and sees the files.
  const partyView = own && c.kind !== 'historical_claim';
  // A party who did not open the case (the reported person, the student of a claimed relationship)
  // gets nothing of it through cases.get: here, no facts the reviewers weigh about the other party
  // (a report's reason and details) and no reason of the decision.
  const outsideParty = partyView && c.kind !== 'relationship_dispute' && c.openedByUserId !== p.user.id;
  const files = ((await filesOfCases(db, [c.id])).get(c.id) ?? []).filter((f) => !partyView || f.uploadedByUserId === p.user.id);
  // The download's own rule (evidence.ts accessOfFiles): a link and a name only for a file this
  // viewer may open.
  const opens = await openableFiles(db, p, files.map((f) => f.id));
  // A party to the case (a reviewer who is its claimant, teacher or student) reads it as the
  // parties do: no internal note, and no reviewer's role (M10a review, security-2).
  const notes = await db
    .select({ id: reviewNote.id, internal: reviewNote.isInternal, body: reviewNote.body, createdAt: reviewNote.createdAt, author: reviewNote.authorUserId, role: authUser.role })
    .from(reviewNote)
    .leftJoin(authUser, eq(authUser.id, reviewNote.authorUserId))
    .where(own ? and(eq(reviewNote.reviewCaseId, c.id), eq(reviewNote.isInternal, false)) : eq(reviewNote.reviewCaseId, c.id))
    .orderBy(asc(reviewNote.createdAt), asc(reviewNote.id))
    // ...and, like cases.get, the reviewers' notes and their own, never another party's (above).
    .then((rows) => (partyView ? rows.filter((n) => n.author === p.user.id || (n.author !== null && !parties.has(n.author))) : rows));
  const [assignee] = c.assignedToUserId ? await db.select({ role: authUser.role }).from(authUser).where(eq(authUser.id, c.assignedToUserId)) : [];
  const teacherRecord = relationship
    ? await db
        .select({ slug: person.slug, kind: person.kind, lifeStatus: person.lifeStatus, stewardship: person.stewardship, visibility: person.visibility, createdBy: person.createdByUserId })
        .from(person)
        .where(eq(person.id, relationship.teacher.id))
        .then(([t]) => (t ? { slug: t.slug, kind: t.kind, lifeStatus: t.lifeStatus, stewardship: t.stewardship, visibility: t.visibility, createdWithClaim: t.createdBy !== null && t.createdBy === c.openedByUserId } : null))
    : null;
  // The two sides of a dispute, so the reviewer reads whose reply each note is.
  const sides = new Map<string, 'teacher' | 'student'>();
  if (c.kind === 'relationship_dispute' && relationship) {
    const rows = await db
      .select({ id: person.id, userId: person.claimedByUserId })
      .from(person)
      .where(inArray(person.id, [relationship.teacher.id, relationship.student.id]));
    for (const row of rows) if (row.userId) sides.set(row.userId, row.id === relationship.teacher.id ? 'teacher' : 'student');
  }
  const schoolView = c.kind === 'school_listing' && c.schoolId ? await schoolCaseView(db, c.schoolId) : null;
  const organizationView = c.kind === 'organization_application' && c.organizationId ? await organizationCaseView(db, c.organizationId) : null;
  const identityStatus = c.kind === 'identity_report' ? ((await reportOfCase(db, c.id))?.status ?? null) : null;
  const abilitiesNow = abilities(p, c, relationship?.status ?? schoolView?.status ?? organizationView?.status ?? identityStatus, own);
  // M25: the first decider never decides an appeal of their decision, nor the case it reopened.
  const firstDecider =
    c.kind === 'decision_appeal' ? (await appealOfCase(db, c.id))?.originalDeciderUserId === p.user.id : await decidedBeforeAppeal(db, c.id, p.user.id);
  const { can, decideNote } = firstDecider
    ? { can: { ...abilitiesNow.can, verify: false, reject: false, needsInfo: false }, decideNote: 'You decided this case before its appeal: another member of staff decides it now.' }
    : abilitiesNow;
  const facts = await subjectOf(db, c, p.user.id);
  const subject =
    facts && outsideParty
      ? { label: facts.label, person: facts.person, facts: [] }
      : facts?.takeDown
        ? { ...facts, takeDown: { ...facts.takeDown, allowed: !own && hasStaff2FA(p, TAKEDOWN_ROLES) } }
        : facts;
  const confirmations = own ? [] : await confirmationsOfCase(db, c);
  const identity = await identityCaseView(db, p, c, own);
  const reviewers = can.assignOthers
    ? (
        await db
          .select({ id: authUser.id, name: authUser.name, role: authUser.role })
          .from(authUser)
          .where(and(inArray(authUser.role, [...assignableRoles(c.kind)]), eq(authUser.banned, false)))
          .orderBy(asc(authUser.name), asc(authUser.id))
          .limit(200)
      )
        .filter((r) => !parties.has(r.id))
        .map((r) => ({ id: r.id, label: `${r.name || 'Reviewer'} (${r.role})${r.id === p.user.id ? ' — you' : ''}` }))
    : [];
  return {
    id: c.id,
    kind: c.kind,
    kindLabel: REVIEW_KIND_LABELS[c.kind],
    status: c.status,
    statusLabel: REVIEW_STATUS_LABELS[c.status],
    openedAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
    resolution: c.resolution,
    resolutionReason: outsideParty ? null : c.resolutionReason,
    resolvedAt: c.resolvedAt?.toISOString() ?? null,
    assignee: c.assignedToUserId ? { me: c.assignedToUserId === p.user.id, role: own ? null : (assignee?.role ?? null) } : null,
    relationship,
    teacherRecord,
    school: schoolView,
    organization: organizationView,
    files: files.map((f) => fileView(f, opens.has(f.id))),
    notes: notes.map((n) => ({
      id: n.id,
      internal: n.internal,
      body: n.body,
      createdAt: n.createdAt.toISOString(),
      author: n.author === p.user.id ? 'you' : n.author !== null && parties.has(n.author) ? 'claimant' : 'reviewer',
      authorRole: own || (n.author !== null && parties.has(n.author)) ? null : (n.role ?? null),
      authorSide: n.author !== null && n.author !== p.user.id && parties.has(n.author) ? (sides.get(n.author) ?? null) : null,
    })),
    subject,
    decisions: c.kind === 'person_claim' && c.relationshipId === null ? SELF_CLAIM_DECISIONS : DECISION_TEXT[c.kind as Exclude<ReviewCaseKind, 'deletion_request'>],
    can: { ...can, askTeacher: confirmations.length > 0 && mayAskTeacher(p, c, own) && !firstDecider },
    confirmations,
    identity,
    decideNote,
    reviewers,
  };
}

/**
 * M10b: what a profile claim, an instructor verification or a report is about, as facts for the
 * case card. Never an e-mail address: a claim says only whether the invitation went to the address
 * the claimant signed up with.
 */
async function subjectOf(db: Executor, c: CaseRow, viewerId: string): Promise<ReviewCaseView['subject']> {
  // M25: the governance kinds (succession.ts, disputes.ts, stewardship.ts).
  if (c.kind === 'succession_request') {
    const facts = await successionFacts(db, c.id);
    return facts ? { label: 'The owner whose administration is asked for', person: c.personId ? ((await peopleRefs([c.personId])).get(c.personId) ?? null) : null, facts } : null;
  }
  if (c.kind === 'lineage_report') {
    const facts = await lineageReportFacts(db, c.id);
    return facts ? { label: 'The reported relationship', person: null, facts: facts.facts } : null;
  }
  if (c.kind === 'decision_appeal') {
    const facts = await appealFacts(db, c.id, viewerId);
    return facts ? { label: 'The appealed decision', person: null, facts } : null;
  }
  if (c.kind === 'record_proposal') {
    const facts = await proposalFacts(db, c.id);
    return facts ? { label: 'The shared record', person: c.personId ? ((await peopleRefs([c.personId])).get(c.personId) ?? null) : null, facts } : null;
  }
  if (c.kind === 'identity_report') {
    return { label: 'The profile reported', person: c.personId ? ((await peopleRefs([c.personId])).get(c.personId) ?? null) : null, facts: await identityFacts(db, c.id) };
  }
  if (!c.personId || (c.kind !== 'person_claim' && c.kind !== 'instructor_verification' && c.kind !== 'profile_report')) return null;
  const ref = (await peopleRefs([c.personId])).get(c.personId) ?? null;
  const [record] = await db
    .select({
      kind: person.kind,
      lifeStatus: person.lifeStatus,
      stewardship: person.stewardship,
      visibility: person.visibility,
      claimedBy: person.claimedByUserId,
      takenDownAt: person.takenDownAt,
      takenDownReason: person.takenDownReason,
    })
    .from(person)
    .where(eq(person.id, c.personId));
  if (c.kind === 'person_claim') {
    const [sent] = c.relationshipId
      ? await db
          .select({ matches: sql<boolean | null>`lower(${invitation.email}) = lower((SELECT u.email FROM auth_user u WHERE u.id = ${invitation.acceptedByUserId}))` })
          .from(invitation)
          .where(and(eq(invitation.relationshipId, c.relationshipId), eq(invitation.status, 'accepted')))
          .orderBy(desc(invitation.acceptedAt))
          .limit(1)
      : [];
    const [own] = c.openedByUserId ? await db.select({ id: person.id }).from(person).where(and(eq(person.claimedByUserId, c.openedByUserId), isNull(person.deletedAt))) : [];
    // ADR 0040: a claim asked from the record's public page, with no invitation and no student.
    const self = c.relationshipId === null;
    const [joined] = self ? await db.select({ join: personClaim.joinOwnProfile }).from(personClaim).where(eq(personClaim.reviewCaseId, c.id)).limit(1) : [];
    const [others] = self
      ? await db
          .select({ n: count() })
          .from(reviewCase)
          .where(and(eq(reviewCase.kind, 'person_claim'), eq(reviewCase.personId, c.personId), inArray(reviewCase.status, [...OPEN_REVIEW_CASE_STATUSES]), ne(reviewCase.id, c.id)))
      : [];
    return {
      label: 'The record claimed',
      person: ref,
      facts: [
        {
          label: 'Record',
          value: [
            record?.stewardship === 'unclaimed' ? 'Unclaimed record' : record?.stewardship === 'self' ? 'Claimed' : 'Kept by the archive',
            record?.lifeStatus === 'living' ? 'living' : null,
            record?.visibility === 'public' ? 'public' : 'not public',
            self ? null : 'created by the student who invited the teacher',
          ]
            .filter(Boolean)
            .join(' · '),
        },
        self
          ? { label: 'Source', value: 'Asked from the profile’s public page, without an invitation: check who the claimant is from their note and their evidence' }
          : {
              label: 'Invitation',
              value:
                sent?.matches === true
                  ? 'Sent to the address the claimant signed up with'
                  : sent?.matches === false
                    ? 'Sent to another address than the one the claimant signed up with'
                    : 'The address it was sent to is no longer kept',
            },
        ...(self ? [{ label: 'Other open claims of this record', value: String(others?.n ?? 0) }] : []),
        { label: 'Claimant', value: own && own.id !== c.personId ? 'Has a profile of their own now' : 'An account without a profile of its own' },
        // ADR 0099: approving joins this record to the claimant's own profile.
        ...(joined?.join
          ? [{ label: 'Request', value: 'Join this record to the claimant’s own profile: approving moves its links, other spellings and biography there, and its address redirects' }]
          : []),
      ],
    };
  }
  if (c.kind === 'instructor_verification') {
    const [account] = record?.claimedBy ? await db.select({ type: authUser.accountType }).from(authUser).where(eq(authUser.id, record.claimedBy)) : [];
    return {
      label: 'The instructor',
      person: ref,
      facts: [{ label: 'Account type', value: account?.type === 'sifu' ? 'Sifu' : account ? 'Student' : 'No account' }],
    };
  }
  const [report] = await db.select({ reason: contentReport.reason, details: contentReport.details, status: contentReport.status }).from(contentReport).where(eq(contentReport.reviewCaseId, c.id));
  return {
    label: 'The reported profile',
    person: ref,
    facts: [
      { label: 'Reason', value: report ? REPORT_REASON_LABELS[report.reason] : 'Not recorded' },
      { label: 'Details', value: report?.details ?? 'None given' },
      { label: 'Record', value: record?.stewardship === 'self' ? 'Claimed by the person' : record?.stewardship === 'platform' ? 'Kept by the archive' : 'Unclaimed record' },
      {
        label: 'Public pages',
        value: record?.takenDownAt ? 'Taken down by staff' : record?.visibility === 'public' ? 'The profile is shown' : 'The profile is not public',
      },
    ],
    takeDown: { held: record?.takenDownAt != null, reason: record?.takenDownReason ?? null, allowed: false },
  };
}

// --- review.assign -----------------------------------------------------------------------------

/** The replayed outcome of a review key, or null when the key is new. */
async function replayReview(tx: Executor, p: Principal, key: string, relationshipId: string | null, expect: { to: string; reason: string }): Promise<boolean> {
  const replay = await replayOf(tx, p.user.id, key);
  if (!replay) return false;
  if (replay.relationshipId !== relationshipId || replay.toStatus !== expect.to || replay.reason !== expect.reason) throw keyReused();
  return true;
}

export interface ReviewResult {
  case: ReviewCaseView;
  replayed: boolean;
}

/**
 * review.assign: a reviewer takes a case (assigneeId = their own id), an administrator gives it to
 * another reviewer, the assignee or an administrator unassigns it (null). An open case taken is in
 * review; one unassigned is open again. Written as a relationship_event (the relationship keeps its
 * status; the reason says assigned or unassigned) and the audit row review.assign.
 */
export async function assignReviewCase(principal: Principal | null, raw: z.input<typeof reviewAssignInput>, meta: RequestMeta): Promise<ReviewResult> {
  const p = requireStaff2FA(principal);
  const parsed = reviewAssignInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', { assigneeId: parsed.error.issues[0]?.message ?? 'Choose a reviewer.' });
  const input = parsed.data;
  const db = getDb();
  const admin = hasStaff2FA(p, ['admin']);
  try {
    const replayed = await db.transaction(async (tx) => {
      const seen = await caseById(tx, input.caseId);
      if (!seen) throw notFound();
      if (
        (seen.kind === 'school_listing' && !seen.schoolId) ||
        (seen.kind === 'organization_application' && !seen.organizationId) ||
        (seen.kind === 'historical_claim' && !seen.relationshipId)
      ) {
        throw new ServiceError('CONFLICT', 'Cases of this kind are handled from a later version of the review tool.');
      }
      // The relationship, then its case: the order of review.decide and relationships.withdraw. The
      // relationship_event written below takes a KEY SHARE lock on the relationship (its foreign
      // key), so taking the case first would deadlock against them (M10a review, code-1). A listing
      // case (M11): its school, then the case (the order of schools.submit and school-review.ts).
      if (seen.kind === 'school_listing') await lockListing(tx, seen.schoolId!);
      // M15: an application's organization, then the case (the order of organization-review.ts).
      else if (seen.kind === 'organization_application') await lockApplication(tx, seen.organizationId!);
      else if (seen.relationshipId) await rowById(tx, seen.relationshipId, true);
      const c = await caseById(tx, input.caseId, true);
      if (!c || (c.kind === 'historical_claim' && !c.relationshipId)) throw notFound();
      const reason = input.assigneeId ? 'assigned' : 'unassigned';
      // A historical claim keeps its history in relationship_event (M10a); the other kinds in
      // review_event (M10b, review-core.ts).
      if (c.kind === 'historical_claim') {
        if (await replayReview(tx, p, input.idempotencyKey, c.relationshipId, { to: 'under_review', reason })) return true;
      } else {
        const replay = await caseReplayOf(tx, p.user.id, input.idempotencyKey);
        if (replay) {
          if (replay.caseId !== c.id || replay.action !== (input.assigneeId ? 'assign' : 'unassign')) throw keyReused();
          return true;
        }
      }
      if (await ownSide(tx, p, c)) throw new ServiceError('FORBIDDEN', 'This case is about you: another reviewer handles it.');
      if (!isOpen(c.status)) throw new ServiceError('CONFLICT', 'This case has been decided or closed.');
      if (input.assigneeId === null) {
        if (c.assignedToUserId === null) return false;
        if (c.assignedToUserId !== p.user.id && !admin) throw new ServiceError('FORBIDDEN', 'Only the reviewer it is assigned to, or an administrator, can unassign this case.');
      } else if (input.assigneeId === p.user.id) {
        // A dispute or a report: only its deciders take it (review-core.ts ASSIGNED_TO_DECIDERS).
        if (!hasStaff2FA(p, assignableRoles(c.kind))) throw new ServiceError('FORBIDDEN', 'Only the reviewers who decide cases of this kind can take this case.');
      } else {
        if (!admin) throw new ServiceError('FORBIDDEN', 'Only an administrator can give a case to another reviewer.');
        const [other] = await tx
          .select({ id: authUser.id })
          .from(authUser)
          .where(and(eq(authUser.id, input.assigneeId), inArray(authUser.role, [...assignableRoles(c.kind)]), eq(authUser.banned, false)));
        if (!other) throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', { assigneeId: 'Choose a reviewer from the list.' });
        // Nor is a case given to one of its parties (M10a review, security-2).
        if ((await partiesOf(tx, c)).has(input.assigneeId)) {
          throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', { assigneeId: 'This claim is about that reviewer: choose another one.' });
        }
      }
      if (c.assignedToUserId === input.assigneeId) return false;
      const status = input.assigneeId === null ? (c.status === 'in_review' ? 'open' : c.status) : c.status === 'open' ? 'in_review' : c.status;
      await tx.update(reviewCase).set({ assignedToUserId: input.assigneeId, status, updatedAt: new Date() }).where(eq(reviewCase.id, c.id));
      if (c.kind === 'historical_claim') {
        await recordEvent(tx, { relationshipId: c.relationshipId!, from: 'under_review', to: 'under_review', actor: p, role: p.user.role, reason, key: input.idempotencyKey });
      } else {
        await recordCaseEvent(tx, { caseId: c.id, action: input.assigneeId ? 'assign' : 'unassign', from: c.status, to: status, actor: p, key: input.idempotencyKey });
      }
      await writeAudit(tx, {
        action: 'review.assign',
        actorUserId: p.user.id,
        actorRole: p.user.role,
        subjectType: 'review_case',
        subjectId: c.id,
        before: { assignedToUserId: c.assignedToUserId, status: c.status },
        after: { assignedToUserId: input.assigneeId, status },
        requestId: meta.requestId,
        ipHmac: meta.ipHmac,
      });
      return false;
    });
    return { case: await getReviewCase(p, { id: input.caseId }), replayed };
  } catch (error) {
    if (isKeyConflict(error) || isCaseKeyConflict(error)) throw keyReused();
    throw error;
  }
}

// --- review.decide -----------------------------------------------------------------------------

/** The notice and the e-mail of a decision, to the student. */
async function tellStudent(tx: Transaction, row: RelRow, decision: 'verified' | 'rejected' | 'needs_info', eventId: string, shown = true): Promise<void> {
  const student = await accountOf(tx, row.studentPersonId);
  if (!student) return;
  const teacherNames = await namesFor(tx, row.teacherPersonId);
  // Review 2026-11-14 (DEFAULT D03): a verified link whose end is private is confirmed, not public yet.
  const payload = { relationshipId: row.id, decision, ...(decision === 'verified' && !shown ? { shown: false } : {}) };
  // No e-mail without the teacher's name.
  if (teacherNames.length === 0) {
    await notify(tx, student.id, 'review.decided', payload);
    return;
  }
  const recipientNames = await namesFor(tx, row.studentPersonId);
  await notify(tx, student.id, 'review.decided', payload, {
    email: {
      template: 'review-decided',
      idempotencyKey: `review-decided:${eventId}`,
      data: {
        decision,
        teacherNames,
        lineageName: row.lineageName,
        url: url('/dashboard/teachers'),
        ...(recipientNames.length > 0 ? { recipientNames } : {}),
        ...(decision === 'verified' && !shown ? { shown: false } : {}),
      },
    },
  });
}

/**
 * review.decide: verify, refuse (with the reason the claimant reads) or ask for more information
 * (needs_info, with the question) on a historical teacher claim (see the top of this file).
 */
export async function decideReviewCase(principal: Principal | null, raw: z.input<typeof reviewDecideInput>, meta: RequestMeta): Promise<ReviewResult> {
  const p = requireStaff2FA(principal);
  const parsed = reviewDecideInput.safeParse(raw);
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    for (const issue of parsed.error.issues) fields[String(issue.path[0] ?? 'form')] ??= issue.message;
    throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', fields);
  }
  const input = parsed.data;
  const db = getDb();
  // M11: a school listing is decided by school-review.ts (no relationship, no evidence).
  const [kindOf] = await db.select({ kind: reviewCase.kind }).from(reviewCase).where(eq(reviewCase.id, input.caseId));
  if ((input.suspend || input.unsettled) && kindOf && kindOf.kind !== 'identity_report') {
    throw new ServiceError('BAD_REQUEST', 'Only an impersonation report suspends an account or closes unsettled.', { suspend: 'Only an impersonation report suspends an account.' });
  }
  if (input.takeDown && kindOf && kindOf.kind !== 'profile_report') throw new ServiceError('BAD_REQUEST', 'Only an upheld report about a profile takes the profile down.', { takeDown: 'Only an upheld report about a profile takes the profile down.' });
  if (kindOf?.kind === 'school_listing') {
    const replayed = await decideSchoolListing(p, input, meta);
    return { case: await getReviewCase(p, { id: input.caseId }), replayed };
  }
  // M15: an organization's application is decided by organization-review.ts.
  if (kindOf?.kind === 'organization_application') {
    const replayed = await decideOrganizationApplication(p, input, meta);
    return { case: await getReviewCase(p, { id: input.caseId }), replayed };
  }
  const admin = hasStaff2FA(p, ['admin']);
  const to = input.decision === 'verify' ? 'verified' : input.decision === 'reject' ? 'rejected' : 'under_review';
  const reason = input.decision === 'needs_info' ? 'needs_info' : 'review';
  try {
    const outcome = await db.transaction(async (tx) => {
      // 1. One verification at a time, everywhere (plan §6.3), as an approval.
      if (input.decision === 'verify') await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${VERIFY_LOCK}))`);
      const seen = await caseById(tx, input.caseId);
      if (!seen) throw notFound();
      // M10b: profile claims, instructor verifications, reports and disputes (review-kinds.ts).
      if (seen.kind !== 'historical_claim') return decideOtherKind(tx, p, seen, input, admin, meta);
      if (!seen.relationshipId) throw new ServiceError('CONFLICT', 'Cases of this kind are decided from a later version of the review tool.');
      // 2. The relationship, then its case (the order relationships.withdraw takes them).
      const row = await rowById(tx, seen.relationshipId, true);
      const c = await caseById(tx, input.caseId, true);
      if (!row || !c) throw notFound();
      if (await replayReview(tx, p, input.idempotencyKey, row.id, { to, reason })) return { replayed: true, tags: [] as string[] };
      if (await ownSide(tx, p, c)) throw new ServiceError('FORBIDDEN', 'This claim is about you: another reviewer decides it.');
      if (input.decision !== 'needs_info' && !hasStaff2FA(p, DECIDE_ROLES)) {
        throw new ServiceError('FORBIDDEN', 'An archivist or an administrator verifies or refuses a historical claim.');
      }
      if (c.assignedToUserId !== p.user.id && !admin) throw new ServiceError('FORBIDDEN', 'Assign the case to yourself before you decide it.');
      if (!isOpen(c.status) || row.status !== 'under_review' || row.verificationPath !== 'committee_review') {
        throw new ServiceError('CONFLICT', row.status === 'withdrawn' ? 'The claimant has withdrawn this claim.' : 'This case has been decided or closed.');
      }
      const now = new Date();

      if (input.decision === 'needs_info') {
        await tx.update(reviewCase).set({ status: 'needs_info', updatedAt: now }).where(eq(reviewCase.id, c.id));
        await tx.insert(reviewNote).values({ reviewCaseId: c.id, authorUserId: p.user.id, body: input.reason!, isInternal: false, idempotencyKey: input.idempotencyKey });
        const eventId = await recordEvent(tx, { relationshipId: row.id, from: 'under_review', to: 'under_review', actor: p, role: p.user.role, reason, key: input.idempotencyKey });
        await writeAudit(tx, {
          action: 'review.needs_info',
          actorUserId: p.user.id,
          actorRole: p.user.role,
          subjectType: 'review_case',
          subjectId: c.id,
          before: { status: c.status },
          after: { status: 'needs_info', relationshipId: row.id },
          requestId: meta.requestId,
          ipHmac: meta.ipHmac,
        });
        await tellStudent(tx, row, 'needs_info', eventId);
        return { replayed: false, tags: [] as string[] };
      }

      // The files the decision rests on, for audit_log.evidence_ids.
      const basis = ((await filesOfCases(tx, [c.id])).get(c.id) ?? []).map((f) => f.id);

      if (input.decision === 'reject') {
        await tx.update(teachingRelationship).set({ status: 'rejected', statusReason: 'review', updatedAt: now }).where(eq(teachingRelationship.id, row.id));
        await tx
          .update(reviewCase)
          .set({ status: 'resolved', resolution: 'rejected', resolutionReason: input.reason, resolvedAt: now, updatedAt: now })
          .where(eq(reviewCase.id, c.id));
        const eventId = await recordEvent(tx, { relationshipId: row.id, from: 'under_review', to: 'rejected', actor: p, role: p.user.role, reason, key: input.idempotencyKey });
        await writeAudit(tx, {
          action: 'relationship.reject',
          actorUserId: p.user.id,
          actorRole: p.user.role,
          subjectType: 'teaching_relationship',
          subjectId: row.id,
          before: { status: 'under_review' },
          after: { status: 'rejected', verificationPath: 'committee_review', caseId: c.id },
          evidenceIds: basis,
          requestId: meta.requestId,
          ipHmac: meta.ipHmac,
        });
        await writeAudit(tx, {
          action: 'review.resolve',
          actorUserId: p.user.id,
          actorRole: p.user.role,
          subjectType: 'review_case',
          subjectId: c.id,
          before: { status: c.status },
          after: { status: 'resolved', resolution: 'rejected', relationshipId: row.id },
          requestId: meta.requestId,
          ipHmac: meta.ipHmac,
        });
        await tellStudent(tx, row, 'rejected', eventId);
        return { replayed: false, tags: [] as string[] };
      }

      // verify: 3. a removed profile, the cycle, self and duplicate checks, then the writes.
      const [removed] = await tx
        .select({ id: person.id })
        .from(person)
        .where(and(inArray(person.id, [row.teacherPersonId, row.studentPersonId]), sql`${person.deletedAt} IS NOT NULL`));
      if (removed) throw new ServiceError('CONFLICT', 'This claim can no longer be verified: a profile was removed.');
      if (await closesCycle(tx, row.teacherPersonId, row.studentPersonId)) throw new ServiceError('CONFLICT', CYCLE_MESSAGE);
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
      if (duplicate) throw new ServiceError('CONFLICT', 'This training is already confirmed in this lineage.');
      // Review 2026-11-14 (owner decision): a teacher whose life status is unknown is treated as
      // living, and the verify panel asks the plain question first. The evidence shows a death (with
      // a written reason that cites it): the record becomes deceased and the verify publishes it.
      // Or the reviewer cannot establish it: the claim may still be verified, and the record stays
      // hidden until someone does (archive.update).
      const [teacher] = await tx.select({ lifeStatus: person.lifeStatus }).from(person).where(eq(person.id, row.teacherPersonId)).for('update');
      let deathEstablished = false;
      if (teacher?.lifeStatus === 'unknown') {
        if (!input.deceased) throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', { deceased: CHOOSE_DECEASED });
        if (input.deceased === 'established') {
          if (!input.reason) throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', { reason: DECEASED_REASON_MESSAGE });
          await establishDeceased(tx, p, row.teacherPersonId, { reason: input.reason, reviewCaseId: c.id, evidenceIds: basis }, meta);
          deathEstablished = true;
        }
      }
      const verified = await markVerified(tx, row, p.user.id, now);
      const shown = await bothPublic(tx, row.teacherPersonId, row.studentPersonId);
      await tx
        .update(reviewCase)
        .set({ status: 'resolved', resolution: 'approved', resolutionReason: input.reason, resolvedAt: now, updatedAt: now })
        .where(eq(reviewCase.id, c.id));
      const eventId = await recordEvent(tx, { relationshipId: row.id, from: 'under_review', to: 'verified', actor: p, role: p.user.role, reason, key: input.idempotencyKey });
      await writeAudit(tx, {
        action: 'relationship.verify',
        actorUserId: p.user.id,
        actorRole: p.user.role,
        subjectType: 'teaching_relationship',
        subjectId: row.id,
        before: { status: 'under_review', visibility: row.visibility, isDisplayPrimary: row.isDisplayPrimary },
        after: {
          status: 'verified',
          visibility: 'public',
          verificationPath: 'committee_review',
          caseId: c.id,
          ...verified,
          shown,
          // The teacher's life status the decision was made on: unknown, and whether the death was established.
          ...(teacher?.lifeStatus === 'unknown' ? { lifeStatus: deathEstablished ? 'deceased' : 'unknown', deathEstablished } : {}),
          lineageId: row.lineageId,
        },
        evidenceIds: basis,
        requestId: meta.requestId,
        ipHmac: meta.ipHmac,
      });
      await writeAudit(tx, {
        action: 'review.resolve',
        actorUserId: p.user.id,
        actorRole: p.user.role,
        subjectType: 'review_case',
        subjectId: c.id,
        before: { status: c.status },
        after: { status: 'resolved', resolution: 'approved', relationshipId: row.id },
        requestId: meta.requestId,
        ipHmac: meta.ipHmac,
      });
      await tellStudent(tx, row, 'verified', eventId, shown);
      // The derived lineage_membership, from the worker (plan §6.3, §6.4), as for an approval.
      await enqueue(tx, QUEUE.lineageRecompute, { lineageIds: [row.lineageId] });
      return { replayed: false, tags: await publicTags(tx, row) };
    });
    if (outcome.tags.length > 0) invalidatePublic(outcome.tags, 'procedure');
    // ADR 0089: the photos an impostor added, once the decision that removed them committed.
    if ('photos' in outcome && outcome.photos && outcome.photos.length > 0) await deletePhotoFiles(outcome.photos);
    return { case: await getReviewCase(p, { id: input.caseId }), replayed: outcome.replayed };
  } catch (error) {
    if (isKeyConflict(error) || isNoteKeyConflict(error) || isCaseKeyConflict(error)) throw keyReused();
    throw error;
  }
}

/**
 * M10b: the decision on a case of another kind than a historical claim, after the same checks in
 * the same order: the relationship (when the case has one), then the case, both FOR UPDATE; a
 * repeated key replays (review_event); the reviewer is no party, may decide this kind
 * (review-core.ts DECIDERS) and holds the case (or is an administrator); the case is open. The
 * writes are review-kinds.ts decideKind.
 */
async function decideOtherKind(
  tx: Transaction,
  p: Principal,
  seen: CaseRow,
  input: z.output<typeof reviewDecideInput>,
  admin: boolean,
  meta: RequestMeta,
): Promise<{ replayed: boolean; tags: string[]; photos?: { id: string; storageKey: string }[] }> {
  // M11: a school listing is decided by school-review.ts before this transaction (decideReviewCase).
  if (seen.kind === 'school_listing' || seen.kind === 'organization_application') throw new ServiceError('CONFLICT', 'This case has been decided or closed.');
  const row = seen.relationshipId ? await rowById(tx, seen.relationshipId, true) : null;
  const c = await caseById(tx, seen.id, true);
  if (!c) throw notFound();
  const action = input.decision === 'verify' ? 'approve' : input.decision === 'reject' ? 'reject' : 'needs_info';
  const replay = await caseReplayOf(tx, p.user.id, input.idempotencyKey);
  if (replay) {
    if (replay.caseId !== c.id || replay.action !== action) throw keyReused();
    return { replayed: true, tags: [] };
  }
  if (await ownSide(tx, p, c)) throw new ServiceError('FORBIDDEN', 'This case is about you: another reviewer decides it.');
  const kind = c.kind as Exclude<ReviewCaseKind, 'deletion_request'>;
  if ((input.decision !== 'needs_info' || kind === 'relationship_dispute' || kind === 'identity_report') && !hasStaff2FA(p, DECIDERS[kind])) {
    throw new ServiceError('FORBIDDEN', DECIDER_TEXT[kind]?.split('.')[0]?.concat('.') ?? 'You cannot decide cases of this kind.');
  }
  if (input.decision === 'needs_info' && kind === 'profile_report') throw new ServiceError('CONFLICT', 'A report is upheld or dismissed.');
  if (c.assignedToUserId !== p.user.id && !admin) throw new ServiceError('FORBIDDEN', 'Assign the case to yourself before you decide it.');
  if (!isOpen(c.status)) throw new ServiceError('CONFLICT', 'This case has been decided or closed.');
  // M25: after an upheld appeal, the first decider does not decide the case again.
  if (await decidedBeforeAppeal(tx, c.id, p.user.id)) throw new ServiceError('FORBIDDEN', 'You decided this case before its appeal: another member of staff decides it now.');
  if (c.kind === 'identity_report') {
    const decided = await decideIdentityReport(tx, p, c, input, meta);
    return { replayed: false, tags: decided.tags, photos: decided.photos };
  }
  const outcome = GOVERNANCE_KINDS.has(c.kind) ? await decideGovernanceKind(tx, p, c, input, meta) : await decideKind(tx, p, c, row, input, meta);
  return { replayed: false, tags: outcome.tags };
}

function isNoteKeyConflict(error: unknown): boolean {
  const pg = pgErrorOf(error);
  return pg?.code === '23505' && pg.constraint === 'review_note_idempotency_key';
}

// --- review.note -------------------------------------------------------------------------------

/** review.note: an internal note on a case, for reviewers only (never shown to the parties). */
export async function addReviewNote(principal: Principal | null, raw: z.input<typeof reviewNoteInput>, meta: RequestMeta): Promise<ReviewResult> {
  const p = requireStaff2FA(principal);
  const parsed = reviewNoteInput.safeParse(raw);
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    for (const issue of parsed.error.issues) fields[String(issue.path[0] ?? 'form')] ??= issue.message;
    throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', fields);
  }
  const input = parsed.data;
  const db = getDb();
  try {
    const replayed = await db.transaction(async (tx) => {
      const c = await caseById(tx, input.caseId, true);
      if (!c) throw notFound();
      const [earlier] = await tx
        .select({ caseId: reviewNote.reviewCaseId, body: reviewNote.body })
        .from(reviewNote)
        .where(and(eq(reviewNote.authorUserId, p.user.id), eq(reviewNote.idempotencyKey, input.idempotencyKey)));
      if (earlier) {
        if (earlier.caseId !== c.id || earlier.body !== input.body) throw keyReused();
        return true;
      }
      if (await ownSide(tx, p, c)) throw new ServiceError('FORBIDDEN', 'This claim is about you: another reviewer handles it.');
      const [note] = await tx
        .insert(reviewNote)
        .values({ reviewCaseId: c.id, authorUserId: p.user.id, body: input.body, isInternal: true, idempotencyKey: input.idempotencyKey })
        .returning({ id: reviewNote.id });
      await tx.update(reviewCase).set({ updatedAt: new Date() }).where(eq(reviewCase.id, c.id));
      await writeAudit(tx, {
        action: 'review.note',
        actorUserId: p.user.id,
        actorRole: p.user.role,
        subjectType: 'review_case',
        subjectId: c.id,
        after: { noteId: note!.id, internal: true, length: input.body.length },
        requestId: meta.requestId,
        ipHmac: meta.ipHmac,
      });
      return false;
    });
    return { case: await getReviewCase(p, { id: input.caseId }), replayed };
  } catch (error) {
    if (isNoteKeyConflict(error)) throw keyReused();
    throw error;
  }
}

// --- The archival edit (In scope 5, plan §6.6) --------------------------------------------------

export const archiveGetInput = z.object({ slug: z.string().trim().min(1).max(120).regex(/^[a-z0-9-]+$/, { error: 'No such record.' }) });

const optionalName = z
  .string()
  .max(NAME_MAX_LENGTH * 2)
  .transform((s) => cleanName(s))
  .nullish()
  .transform((s) => (s ? s : null));

/** As optionalName, but a field that is left out stays undefined ("leave it as it is"). */
const keptName = z
  .string()
  .max(NAME_MAX_LENGTH * 2)
  .transform((s) => cleanName(s))
  .nullish()
  .transform((s) => (s === undefined ? undefined : s ? s : null));

export const archiveUpdateInput = z
  .object({
    personId: z.uuid({ error: 'No such record.' }),
    primaryName: z
      .string({ error: 'Enter the name in Latin letters.' })
      .max(NAME_MAX_LENGTH * 2)
      .transform((s) => cleanName(s)),
    originalName: optionalName,
    originalLang: z
      .string()
      .max(16)
      .nullish()
      .transform((s) => (s ? s : null)),
    /** Walkthrough 2026-12-11 (ADR 0093): the fields the create form has, editable afterwards. */
    // A field that is left out stays as it is (a caller written before these fields existed must
    // not clear them); null, an empty text or an empty list clears it.
    jyutping: keptName,
    pinyin: keptName,
    aliases: keptAliasesField,
    /** A historical record only: the era as the public pages say it, and the years. */
    era: z
      .string()
      .max(PERSON_ERA_MAX * 2)
      .transform((s) => s.normalize('NFC').replace(/\r\n?/g, '\n').trim())
      .nullish()
      .transform((s) => (s === undefined ? undefined : s ? s : null)),
    birthYear: recordYearField.optional(),
    deathYear: recordYearField.optional(),
    lifeStatus: z.enum(['living', 'deceased', 'unknown'], { error: 'Choose a life status.' }),
    /**
     * Owner decision 2026-12-21 (ADR 0099): the basis of a record that becomes a living person's
     * (who agreed, or an administrator's discretion) and how, when it has none recorded yet.
     */
    consentBy: z.enum(LIVING_CONSENT_GIVERS).nullish().transform((v) => v ?? null),
    consentNote: z
      .string()
      .max(LIVING_CONSENT_NOTE_MAX * 2)
      .transform((s) => s.normalize('NFC').replace(/\r\n?/g, '\n').trim())
      .nullish()
      .transform((s) => (s ? s : null)),
    /** The English biography; empty removes it. */
    bio: z
      .string()
      .max(ARCHIVE_BIO_MAX_LENGTH * 2)
      .transform((s) => s.normalize('NFC').replace(/\r\n?/g, '\n').trim())
      .nullish()
      .transform((s) => (s ? s : null)),
    /** Required: why the record changes, kept in the audit row (plan §6.6). */
    reason: z
      .string({ error: 'Write the reason for this edit.' })
      .max(REVIEW_TEXT_MAX * 2)
      .transform((s) => s.normalize('NFC').replace(/\r\n?/g, '\n').trim()),
    /** Optional: files this archivist uploaded for the edit (never a claim's), linked to the record. */
    evidenceIds: z.array(z.uuid({ error: ARCHIVAL_EVIDENCE_MESSAGE })).max(20).default([]),
  })
  .superRefine((input, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (!input.primaryName) issue('primaryName', 'Enter the name in Latin letters.');
    else if (input.primaryName.length > NAME_MAX_LENGTH) issue('primaryName', `Use at most ${NAME_MAX_LENGTH} characters.`);
    else if (!isLatinName(input.primaryName)) issue('primaryName', latinNameRefusal(input.primaryName, 'Use Latin letters here. Add the name in its own script below.'));
    if (input.originalName) {
      const script = input.originalLang ? originalScript(input.originalLang) : undefined;
      if (!script) issue('originalLang', 'Choose the script of this name.');
      else if (input.originalName.length > NAME_MAX_LENGTH) issue('originalName', `Use at most ${NAME_MAX_LENGTH} characters.`);
      else if (!matchesScript(input.originalName, script.lang)) issue('originalName', `This name is not written in ${script.label}.`);
    }
    if (input.jyutping && (input.jyutping.length > NAME_MAX_LENGTH || !isJyutping(input.jyutping))) issue('jyutping', 'Write Jyutping in lower case, with optional tone numbers: sou1 zuk1 cing4.');
    if (input.pinyin && (input.pinyin.length > NAME_MAX_LENGTH || !isPinyin(input.pinyin))) issue('pinyin', 'Write pinyin in Latin letters, with tone marks or tone numbers.');
    if (input.era && input.era.length > PERSON_ERA_MAX) issue('era', `Use at most ${PERSON_ERA_MAX} characters.`);
    // The count of other spellings is judged in the service, against what the record already has.
    checkRecordExtras({ ...input, aliases: input.aliases ?? [], birthYear: input.birthYear ?? null, deathYear: input.deathYear ?? null }, issue, Infinity);
    if (input.bio && input.bio.length > ARCHIVE_BIO_MAX_LENGTH) issue('bio', `Use at most ${ARCHIVE_BIO_MAX_LENGTH} characters.`);
    if (!input.reason) issue('reason', 'Write the reason for this edit.');
    else if (input.reason.length > REVIEW_TEXT_MAX) issue('reason', `Use at most ${REVIEW_TEXT_MAX} characters.`);
    if (input.consentNote && input.consentNote.length > LIVING_CONSENT_NOTE_MAX) issue('consentNote', `Use at most ${LIVING_CONSENT_NOTE_MAX} characters.`);
  });
export type ArchiveUpdateInput = z.input<typeof archiveUpdateInput>;

export interface ArchiveRecordView {
  id: string;
  slug: string;
  kind: string;
  lifeStatus: 'living' | 'deceased' | 'unknown';
  stewardship: 'self' | 'platform' | 'unclaimed';
  visibility: 'public' | 'involved_only';
  /**
   * Review 2026-11: staff hold the record off the public pages (takedown.ts): since when and why,
   * and whether this reviewer may take it down or restore it (a moderator or an administrator,
   * never their own record).
   */
  takeDown: { held: boolean; since: string | null; reason: string | null; allowed: boolean };
  primaryName: string;
  original: { value: string; lang: string } | null;
  /** ADR 0093: the romanizations, the other spellings, the era and the years (a historical record's). */
  jyutping: string | null;
  pinyin: string | null;
  aliases: string[];
  era: string | null;
  birthYear: number | null;
  deathYear: number | null;
  /** ADR 0093: the years alone show the death, so "not known" becomes "Deceased" without a file. */
  yearsShowDeath: boolean;
  bio: string | null;
  files: EvidenceFileView[];
  /** M10b: the record's established links (verified, in arbitration), for "Set in arbitration". */
  relationships: { id: string; role: 'teacher' | 'student'; other: PersonRef; lineageName: string; status: 'verified' | 'in_arbitration' }[];
  /** M10b: this reviewer may set a link in arbitration (a moderator or an administrator). */
  canArbitrate: boolean;
  /** Whether this reviewer may edit it, and why not. */
  editable: boolean;
  refusal: string | null;
  scripts: { lang: string; label: string }[];
  /** ADR 0098: the consent recorded for a living person's record the archive entered (who agreed, when). */
  livingConsent: { consentFrom: (typeof LIVING_CONSENT_GIVERS)[number]; recordedAt: string } | null;
}

const SELF_KEPT = 'This record is kept by its owner. Only records kept by the platform or unclaimed are edited here.';
const ARCHIVIST_ONLY = ARCHIVE_EDITOR_ONLY;

async function recordOf(db: Executor, where: SQL, lock = false) {
  const query = db
    .select({
      id: person.id,
      slug: person.slug,
      kind: person.kind,
      lifeStatus: person.lifeStatus,
      stewardship: person.stewardship,
      visibility: person.visibility,
      claimedByUserId: person.claimedByUserId,
      eraText: person.eraText,
      birthYear: person.birthYear,
      deathYear: person.deathYear,
      takenDownAt: person.takenDownAt,
      takenDownReason: person.takenDownReason,
    })
    .from(person)
    .where(and(where, isNull(person.deletedAt)));
  const [row] = lock ? await query.for('update') : await query;
  return row ?? null;
}

async function namesAndBio(db: Executor, personId: string) {
  const names = await db
    .select({ id: personName.id, kind: personName.kind, value: personName.value, script: personName.script, lang: personName.lang, romanization: personName.romanization, isPrimary: personName.isPrimary, sortOrder: personName.sortOrder })
    .from(personName)
    .where(eq(personName.personId, personId))
    .orderBy(asc(personName.sortOrder), asc(personName.id));
  const [bio] = await db.select({ id: personBio.id, body: personBio.body }).from(personBio).where(and(eq(personBio.personId, personId), eq(personBio.lang, 'en')));
  return {
    names,
    primary: names.find((n) => n.isPrimary) ?? null,
    original: names.find((n) => !n.isPrimary && n.kind === 'name') ?? null,
    jyutping: names.find((n) => n.kind === 'romanization' && n.romanization === 'jyutping') ?? null,
    pinyin: names.find((n) => n.kind === 'romanization' && n.romanization === 'pinyin') ?? null,
    aliases: names.filter((n) => !n.isPrimary && n.kind === 'alias' && n.script === 'Latn'),
    bio: bio ?? null,
  };
}

/** archive.get: a record for the archival edit, for any reviewer (only an archivist may save). */
export async function getArchiveRecord(principal: Principal | null, raw: z.input<typeof archiveGetInput>): Promise<ArchiveRecordView> {
  const p = requireStaff2FA(principal);
  const parsed = archiveGetInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError('NOT_FOUND', 'No such record.');
  const db = getDb();
  const record = await recordOf(db, eq(person.slug, parsed.data.slug));
  if (!record) throw new ServiceError('NOT_FOUND', 'No such record.');
  const { primary, original, jyutping, pinyin, aliases, bio } = await namesAndBio(db, record.id);
  const archivist = hasStaff2FA(p, ARCHIVE_ROLES);
  const kept = record.stewardship !== 'self';
  const files = await filesOfPerson(db, record.id);
  // The download's own rule (evidence.ts accessOfFiles): the archivist who uploaded a file and the
  // administrators open it, and only they see its link and its name.
  const opens = await openableFiles(db, p, files.map((f) => f.id));
  const links = await db
    .select({ id: teachingRelationship.id, teacher: teachingRelationship.teacherPersonId, student: teachingRelationship.studentPersonId, lineageName: lineage.name, status: teachingRelationship.status })
    .from(teachingRelationship)
    .innerJoin(lineage, eq(lineage.id, teachingRelationship.lineageId))
    .where(and(or(eq(teachingRelationship.teacherPersonId, record.id), eq(teachingRelationship.studentPersonId, record.id)), inArray(teachingRelationship.status, [...PUBLIC_RELATIONSHIP_STATUSES])))
    .orderBy(asc(teachingRelationship.createdAt), asc(teachingRelationship.id))
    .limit(200);
  const refs = await peopleRefs([...new Set(links.map((l) => (l.teacher === record.id ? l.student : l.teacher)))]);
  const { claimedByUserId, takenDownAt, takenDownReason, eraText, birthYear, deathYear, ...rest } = record;
  const [consent] = await db.select({ consentFrom: livingRecordConsent.consentFrom, at: livingRecordConsent.createdAt }).from(livingRecordConsent).where(eq(livingRecordConsent.personId, record.id));
  return {
    livingConsent: consent ? { consentFrom: consent.consentFrom, recordedAt: consent.at.toISOString() } : null,
    ...rest,
    jyutping: jyutping?.value ?? null,
    pinyin: pinyin?.value ?? null,
    aliases: aliases.map((a) => a.value),
    era: eraText,
    birthYear,
    deathYear,
    yearsShowDeath: record.kind === 'historical' && yearsShowDeath(birthYear, deathYear),
    takeDown: {
      held: takenDownAt !== null,
      since: takenDownAt?.toISOString() ?? null,
      reason: takenDownReason,
      allowed: hasStaff2FA(p, TAKEDOWN_ROLES) && claimedByUserId !== p.user.id,
    },
    relationships: links
      .filter((l) => refs.has(l.teacher === record.id ? l.student : l.teacher))
      .map((l) => ({
        id: l.id,
        role: l.teacher === record.id ? ('teacher' as const) : ('student' as const),
        other: refs.get(l.teacher === record.id ? l.student : l.teacher)!,
        lineageName: l.lineageName,
        status: l.status as 'verified' | 'in_arbitration',
      })),
    canArbitrate: hasStaff2FA(p, DECIDERS.relationship_dispute),
    primaryName: primary?.value ?? '',
    original: original ? { value: original.value, lang: original.lang } : null,
    bio: bio?.body ?? null,
    files: files.map((f) => fileView(f, opens.has(f.id))),
    editable: archivist && kept,
    refusal: !kept ? SELF_KEPT : !archivist ? ARCHIVIST_ONLY : null,
    scripts: ORIGINAL_SCRIPTS.map((s) => ({ lang: s.lang, label: s.label })),
  };
}

export interface ArchiveUpdateResult {
  record: ArchiveRecordView;
  /** False when the edit changed nothing (nothing was written). */
  changed: boolean;
}

/**
 * archive.update: an archivist corrects a record kept by the platform or unclaimed (plan §6.6):
 * the Latin-script display name, the name in its own script, the life status and the English
 * biography. The reason is required; evidence is optional. One audit row person.update with the
 * reason and evidence_ids (names and the biography are never copied into it, plan §6.4). An edit
 * that changes nothing writes nothing, so a repeated submit is harmless.
 */
export async function updateArchiveRecord(principal: Principal | null, raw: ArchiveUpdateInput, meta: RequestMeta): Promise<ArchiveUpdateResult> {
  const p = requireStaff2FA(principal);
  // Who first: a moderator or an administrator is refused before the input is judged.
  if (!hasStaff2FA(p, ARCHIVE_ROLES)) throw new ServiceError('FORBIDDEN', ARCHIVIST_ONLY);
  const parsed = archiveUpdateInput.safeParse(raw);
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    for (const issue of parsed.error.issues) fields[String(issue.path[0] ?? 'form')] ??= issue.message;
    throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', fields);
  }
  const sent = parsed.data;
  const db = getDb();
  const outcome = await db.transaction(async (tx) => {
    const record = await recordOf(tx, eq(person.id, sent.personId), true);
    if (!record) throw new ServiceError('NOT_FOUND', 'No such record.');
    if (record.stewardship === 'self' || record.claimedByUserId) throw new ServiceError('FORBIDDEN', SELF_KEPT);
    const { names, primary, original, jyutping, pinyin, aliases, bio } = await namesAndBio(tx, record.id);
    // Owner decision 2026-12-21 (ADR 0099): the life status decides the kind of record. A record
    // that becomes a living person's is a living record nobody has claimed yet (so the person can
    // claim it, ADR 0040), with the basis recorded; one that stops being a living person's is a
    // historical record the archive keeps. Its links, names, biography and address stay.
    const toLiving = record.kind === 'historical' && sent.lifeStatus === 'living';
    const toHistorical = record.kind === 'living' && sent.lifeStatus !== 'living';
    const [consentRow] = await tx.select({ consentFrom: livingRecordConsent.consentFrom }).from(livingRecordConsent).where(eq(livingRecordConsent.personId, record.id));
    const needsBasis = sent.lifeStatus === 'living' && record.lifeStatus !== 'living' && !consentRow;
    if (needsBasis) {
      const fields: Record<string, string> = {};
      if (!sent.consentBy) fields.consentBy = LIVING_CONSENT_REQUIRED;
      else {
        const refusal = livingBasisRefusal(p, sent.consentBy);
        if (refusal) fields.consentBy = refusal;
      }
      if (!sent.consentNote) fields.consentNote = 'Write how and when the consent was given, or why you decided.';
      if (Object.keys(fields).length > 0) throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', fields);
    }
    const historical = toLiving ? false : record.kind === 'historical' || toHistorical;
    // A field the caller left out keeps the record's value (ADR 0093).
    const input = {
      ...sent,
      jyutping: sent.jyutping === undefined ? (jyutping?.value ?? null) : sent.jyutping,
      pinyin: sent.pinyin === undefined ? (pinyin?.value ?? null) : sent.pinyin,
      aliases: sent.aliases ?? aliases.map((a) => a.value),
      // A record that becomes a living person's drops the era and the years (ADR 0093, 0099).
      era: toLiving || sent.era === undefined ? (historical ? record.eraText : null) : sent.era,
      birthYear: toLiving || sent.birthYear === undefined ? (historical ? record.birthYear : null) : sent.birthYear,
      deathYear: toLiving || sent.deathYear === undefined ? (historical ? record.deathYear : null) : sent.deathYear,
    };
    // A merge can leave a record with more other spellings than the form's limit: they can stay
    // (and be removed), the limit only stops the list growing past it.
    if (input.aliases.length > Math.max(ARCHIVE_ALIASES_MAX, aliases.length)) {
      throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', { aliases: `Write at most ${ARCHIVE_ALIASES_MAX} other spellings.` });
    }
    // ADR 0093: the era and the years belong to a historical record; a living person's are never kept.
    if (!historical && (input.era !== null || input.birthYear !== null || input.deathYear !== null)) {
      throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', { era: 'Only a historical record has an era and years.' });
    }
    const script = input.originalName && input.originalLang ? originalScript(input.originalLang)! : null;
    const nameChanged = primary?.value !== input.primaryName;
    const originalChanged = (original?.value ?? null) !== input.originalName || (input.originalName !== null && original?.lang !== input.originalLang);
    const lifeChanged = record.lifeStatus !== input.lifeStatus;
    const bioChanged = (bio?.body ?? null) !== input.bio;
    const nextJyutping = input.jyutping ? input.jyutping.toLowerCase() : null;
    const jyutpingChanged = (jyutping?.value ?? null) !== nextJyutping;
    const pinyinChanged = (pinyin?.value ?? null) !== input.pinyin;
    const aliasesChanged = aliases.length !== input.aliases.length || aliases.some((a, i) => a.value !== input.aliases[i]);
    const eraChanged = (historical || toLiving) && record.eraText !== input.era;
    const yearsChanged = (historical || toLiving) && (record.birthYear !== input.birthYear || record.deathYear !== input.deathYear);
    const namesChanged = nameChanged || originalChanged || jyutpingChanged || pinyinChanged || aliasesChanged;
    const linked = new Set(
      (await tx.select({ id: evidenceLink.evidenceFileId }).from(evidenceLink).where(eq(evidenceLink.personId, record.id))).map((r) => r.id),
    );
    const freshEvidence = [...new Set(input.evidenceIds)].filter((id) => !linked.has(id));
    if (!namesChanged && !lifeChanged && !bioChanged && !eraChanged && !yearsChanged && freshEvidence.length === 0) return { id: record.id, slug: record.slug, changed: false, tags: [] as string[] };

    // Review 2026-11-14 (owner decision): a person whose life status is unknown is treated as living.
    // A record that is shown publicly is never set to "unknown" (hide it first); and establishing that
    // an unknown record is deceased needs the evidence, which the reason (required above) cites.
    if (lifeChanged && input.lifeStatus === 'unknown' && record.visibility === 'public') {
      throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', { lifeStatus: UNKNOWN_STATUS_MESSAGE });
    }
    const establishesDeath = lifeChanged && record.lifeStatus === 'unknown' && input.lifeStatus === 'deceased';
    // ADR 0093: the years of a historical record can show the death by themselves (born 110 or more
    // years ago, died 30 or more years ago); then the reason is enough.
    const byYears = historical && yearsShowDeath(input.birthYear, input.deathYear);
    // ADR 0099 (owner decision 2026-12-21): an administrator decides on the reason alone.
    if (establishesDeath && !byYears && linked.size + freshEvidence.length === 0 && p.user.role !== 'admin') {
      throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', {
        evidenceIds:
          'A record whose status is not known becomes “Deceased” with the evidence that shows it: attach at least one file and cite it in the reason, or give a year of birth or death old enough to show it.',
      });
    }
    const evidenceError = await linkFilesToPerson(tx, p, record.id, input.evidenceIds);
    if (evidenceError) throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', { evidenceIds: evidenceError });
    const now = new Date();
    if (nameChanged) {
      if (primary) await tx.update(personName).set({ value: input.primaryName, updatedAt: now }).where(eq(personName.id, primary.id));
      else await tx.insert(personName).values({ personId: record.id, kind: 'name', value: input.primaryName, script: 'Latn', lang: 'und-Latn', isPrimary: true, sortOrder: 0 });
    }
    if (originalChanged) {
      if (original && script && input.originalName) {
        await tx.update(personName).set({ value: input.originalName, script: script.script, lang: script.lang, updatedAt: now }).where(eq(personName.id, original.id));
      } else if (original) {
        await tx.delete(personName).where(eq(personName.id, original.id));
      } else if (script && input.originalName) {
        await tx.insert(personName).values({ personId: record.id, kind: 'name', value: input.originalName, script: script.script, lang: script.lang, sortOrder: Math.max(1, ...names.map((n) => n.sortOrder + 1)) });
      }
    }
    let nextOrder = Math.max(2, ...names.map((n) => n.sortOrder + 1));
    for (const [changed, row, value, lang, romanization] of [
      [jyutpingChanged, jyutping, nextJyutping, 'yue-Latn', 'jyutping'],
      [pinyinChanged, pinyin, input.pinyin, 'zh-Latn-pinyin', 'pinyin'],
    ] as const) {
      if (!changed) continue;
      if (row && value) await tx.update(personName).set({ value, updatedAt: now }).where(eq(personName.id, row.id));
      else if (row) await tx.delete(personName).where(eq(personName.id, row.id));
      else if (value) await tx.insert(personName).values({ personId: record.id, kind: 'romanization', value, script: 'Latn', lang, romanization, sortOrder: nextOrder++ });
    }
    if (aliasesChanged) {
      if (aliases.length > 0) await tx.delete(personName).where(inArray(personName.id, aliases.map((a) => a.id)));
      if (input.aliases.length > 0) await tx.insert(personName).values(input.aliases.map((value) => ({ personId: record.id, kind: 'alias' as const, value, script: 'Latn', lang: 'und-Latn', sortOrder: nextOrder++ })));
    }
    const keys = namesChanged ? await writePersonKeys(tx, record.id) : null;
    if (lifeChanged) {
      const kind = toLiving ? { kind: 'living' as const, stewardship: 'unclaimed' as const } : toHistorical ? { kind: 'historical' as const, stewardship: 'platform' as const } : {};
      await tx.update(person).set({ lifeStatus: input.lifeStatus, ...kind, updatedAt: now }).where(eq(person.id, record.id));
    }
    if (needsBasis) await tx.insert(livingRecordConsent).values({ personId: record.id, consentFrom: sent.consentBy!, note: sent.consentNote!, recordedByUserId: p.user.id });
    if (eraChanged || yearsChanged) await tx.update(person).set({ eraText: input.era, birthYear: input.birthYear, deathYear: input.deathYear, updatedAt: now }).where(eq(person.id, record.id));
    if (bioChanged) {
      if (bio && input.bio) await tx.update(personBio).set({ body: input.bio, updatedAt: now }).where(eq(personBio.id, bio.id));
      else if (bio) await tx.delete(personBio).where(eq(personBio.id, bio.id));
      else if (input.bio) await tx.insert(personBio).values({ personId: record.id, lang: 'en', body: input.bio });
    }
    await tx.update(person).set({ updatedAt: now }).where(eq(person.id, record.id));
    // The death is established: a record that already has an established link (verified with "I cannot
    // establish this" earlier) becomes public now, where the other rules allow (publication.ts).
    const published = establishesDeath && (await publishIfEstablished(tx, record.id));
    if (published) await queueRecomputeForPerson(tx, record.id);
    // M25: the record's change history (record_revision), for every edit that changed a field. The
    // fields of ADR 0093 are named in `changed`; the snapshots keep the fields a proposal can restore.
    const changedNames = [
      nameChanged && 'primaryName',
      originalChanged && 'originalName',
      jyutpingChanged && 'jyutping',
      pinyinChanged && 'pinyin',
      aliasesChanged && 'aliases',
      lifeChanged && 'lifeStatus',
      eraChanged && 'era',
      yearsChanged && 'years',
      bioChanged && 'bio',
    ].filter((f): f is string => typeof f === 'string');
    if (changedNames.length > 0) {
      await recordRevisionRow(tx, {
        personId: record.id,
        source: 'archival_edit',
        actorUserId: p.user.id,
        reviewCaseId: null,
        changed: changedNames,
        before: { primaryName: primary?.value ?? '', originalName: original?.value ?? null, originalLang: original?.lang ?? null, lifeStatus: record.lifeStatus, bio: bio?.body ?? null },
        after: { primaryName: input.primaryName, originalName: input.originalName, originalLang: input.originalName && script ? script.lang : null, lifeStatus: input.lifeStatus, bio: input.bio },
        reason: input.reason,
      });
    }
    // Which fields changed, and on what basis: never a name or the biography (plan §6.4).
    await writeAudit(tx, {
      action: 'person.update',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      subjectType: 'person',
      subjectId: record.id,
      before: { lifeStatus: record.lifeStatus, stewardship: record.stewardship, original: original ? { lang: original.lang } : null, bio: bio ? { lang: 'en' } : null },
      after: {
        archival: true,
        changed: { primaryName: nameChanged, originalName: originalChanged, jyutping: jyutpingChanged, pinyin: pinyinChanged, aliases: aliasesChanged, lifeStatus: lifeChanged, era: eraChanged, years: yearsChanged, bio: bioChanged },
        lifeStatus: input.lifeStatus,
        ...(toLiving || toHistorical ? { kind: toLiving ? 'living' : 'historical', stewardship: toLiving ? 'unclaimed' : 'platform' } : {}),
        ...(needsBasis ? { consent: { consentFrom: sent.consentBy, note: { length: sent.consentNote!.length } } } : {}),
        original: input.originalName && script ? { lang: script.lang } : null,
        bio: input.bio ? { lang: 'en', length: input.bio.length } : null,
        ...(keys !== null ? { searchKeys: keys } : {}),
        evidence_ids: [...new Set(input.evidenceIds)],
        ...(establishesDeath ? { deathEstablished: true, byYears: byYears && linked.size + freshEvidence.length === 0, published } : {}),
      },
      reason: input.reason,
      // The column of plan §6.6 (M10a review, requirements-1), not only the copy in `after`.
      evidenceIds: input.evidenceIds,
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
    });
    return { id: record.id, slug: record.slug, changed: true, tags: await neighbourTags(tx, record.id, { ancestors: published }) };
  });
  if (outcome.tags.length > 0) invalidatePublic(outcome.tags, 'procedure');
  return { record: await getArchiveRecord(p, { slug: outcome.slug }), changed: outcome.changed };
}
