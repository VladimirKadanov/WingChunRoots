// The texts of dashboard notifications (plan §6.1, §6.2; milestone M01b, In scope 3). English
// only, and the only place with notification text: a `notification` row stores a template name
// and a payload, and the dashboard (M08) renders it through renderNotification().
//
// A body is a list of segments rather than one string, so that a person's name keeps its `lang`
// attribute and translate="no" when the dashboard renders it (plan §5.3).

import { formatDay, untilPlanEnd } from '../../lib/dates';
import { countryName } from '../../lib/regions';
import { PLAN_CODES } from '../db/schema/common';
import { feature, type FeatureKey, formatAmount, GRANTABLE_PLANS, type PlanCode, PLANS, upgradeBenefits } from '../entitlements/plans';
import type { NameData } from './email/types';
import { rejectionReasonText } from './relationships';

export type NotificationSegment = { text: string } | { name: NameData };

export interface RenderedNotification {
  title: string;
  body: NotificationSegment[];
  /** A link to where the notification is acted on (M08): a local path, never another site. */
  action?: { label: string; href: string };
}

/** What the stored row adds to its payload: when the notification was created. */
export interface NotificationContext {
  createdAt?: Date;
}

export interface NotificationTemplate<Data> {
  readonly name: string;
  /** Checks untrusted data (the jsonb payload); throws NotificationDataError. */
  parse(payload: unknown): Data;
  render(data: Data, context: NotificationContext): RenderedNotification;
  /** Fictional example data (D20) for the tests. */
  readonly sample: Data;
}

export class NotificationDataError extends Error {
  constructor(template: string, problem: string) {
    super(`notification ${template}: ${problem}`);
    this.name = 'NotificationDataError';
  }
}

/** "mail-check.sent": a mail check was sent to the address of the account (pnpm mail:check). */
const mailCheckSent: NotificationTemplate<Record<string, never>> = {
  name: 'mail-check.sent',
  parse(payload) {
    if (payload !== undefined && payload !== null && (typeof payload !== 'object' || Array.isArray(payload))) {
      throw new NotificationDataError('mail-check.sent', 'payload must be an object');
    }
    return {};
  },
  render: () => ({
    title: 'Mail check sent',
    body: [{ text: 'A test message was sent to the e-mail address of your account. You do not need to do anything.' }],
  }),
  sample: {},
};

// --- Plans (M08) ---------------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LANG = /^[a-z]{2,3}(-[A-Za-z0-9]{1,8})*$/;

function payloadObject(template: string, payload: unknown): Record<string, unknown> {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new NotificationDataError(template, 'payload must be an object');
  }
  return payload as Record<string, unknown>;
}

function grantablePlan(template: string, value: unknown): PlanCode {
  if (typeof value !== 'string' || !(GRANTABLE_PLANS as readonly string[]).includes(value)) {
    throw new NotificationDataError(template, 'planCode must be a plan an admin can grant');
  }
  return value as PlanCode;
}

function optionalName(template: string, value: unknown): NameData | null {
  if (value === undefined || value === null) return null;
  const { value: text, lang } = value as Partial<Record<keyof NameData, unknown>>;
  if (typeof text !== 'string' || text.trim() === '' || text.length > 200 || typeof lang !== 'string' || !LANG.test(lang)) {
    throw new NotificationDataError(template, 'requester must be a name with a language tag');
  }
  return { value: text.trim(), lang };
}

function optionalDate(template: string, key: string, value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) throw new NotificationDataError(template, `${key} must be a date`);
  return value;
}

interface PilotAccessRequested {
  requestId: string;
  planCode: PlanCode;
  /**
   * Not stored: services/notifications.ts adds the requester's current name (null without a
   * profile) when an admin's list is read, and `requesterDeleted` when the account is gone.
   */
  requester: NameData | null;
  requesterDeleted: boolean;
  /**
   * Not stored either: true when the session reading the list has not proved the second factor
   * (M08 review round 2, recheck-1). The text then names neither the account nor the plan.
   */
  requesterHidden: boolean;
  /**
   * Not stored either (M08 final check, screens-4): true once the request is no longer open, given
   * or closed, by this admin or another. The notification then says so and offers no review.
   */
  answered: boolean;
}

/**
 * "pilot-access.requested": to every admin, when an account asks for pilot access from an
 * upgrade prompt (plan §5.6). No payment exists in the pilot; the admin may give a test plan.
 */
const pilotAccessRequested: NotificationTemplate<PilotAccessRequested> = {
  name: 'pilot-access.requested',
  parse(payload) {
    const data = payloadObject('pilot-access.requested', payload);
    if (typeof data.requestId !== 'string' || !UUID.test(data.requestId)) {
      throw new NotificationDataError('pilot-access.requested', 'requestId must be a UUID');
    }
    return {
      requestId: data.requestId,
      planCode: grantablePlan('pilot-access.requested', data.planCode),
      requester: optionalName('pilot-access.requested', data.requester),
      requesterDeleted: data.requesterDeleted === true,
      requesterHidden: data.requesterHidden === true,
      answered: data.answered === true,
    };
  },
  render: ({ requestId, planCode, requester, requesterDeleted, requesterHidden, answered }) =>
    requesterHidden
      ? {
          title: 'Pilot access requested',
          body: [{ text: 'An account asked for pilot access. Confirm this session with your authenticator app to see who asked and for which plan.' }],
          // /admin/grants asks for the second factor first and then opens the request (recheck-7).
          action: { label: 'Review the request', href: `/admin/grants?request=${requestId}#give-plan` },
        }
      : requesterDeleted
      ? {
          title: 'Pilot access requested',
          body: [{ text: `A since deleted account asked for pilot access to ${PLANS[planCode].name}. The request was removed with the account.` }],
        }
      : answered
      ? {
          title: 'Pilot access requested',
          // Given or closed, possibly by another administrator: nothing left to review (screens-4).
          body: [
            requester ? { name: requester } : { text: 'An account without a profile' },
            { text: ` asked for ${PLANS[planCode].name}. The request has already been answered.` },
          ],
        }
      : {
          title: 'Pilot access requested',
          body: [requester ? { name: requester } : { text: 'An account without a profile' }, { text: ` asked for ${PLANS[planCode].name}.` }],
          // Straight to the form, filled in with the request (/admin/grants opens it for ?request=).
          action: { label: 'Review the request', href: `/admin/grants?request=${requestId}#give-plan` },
        },
  sample: {
    requestId: '0190a5c0-0000-7000-8000-000000000001',
    planCode: 'pro_sifu',
    requester: { value: 'Demo Sifu Example', lang: 'und-Latn' },
    requesterDeleted: false,
    requesterHidden: false,
    answered: false,
  },
};

interface PlanGranted {
  planCode: PlanCode;
  /** The grant's start; null in rows written before review round 1 (they started at once). */
  startsAt: string | null;
  endsAt: string | null;
}

/** The plan notifications lead to the account's plan, not to the dashboard they are shown on. */
const SEE_YOUR_PLAN = { label: 'See your plan', href: '/account/plan' } as const;
const SEE_YOUR_BILLING = { label: 'Open your plan and billing', href: '/account/plan' } as const;

/**
 * "plan.granted": to the account an admin gave a test or complimentary plan (M08). A grant that
 * starts after the notification says from when (review round 1, security-4): until then the
 * account's plan has not changed.
 */
const planGranted: NotificationTemplate<PlanGranted> = {
  name: 'plan.granted',
  parse(payload) {
    const data = payloadObject('plan.granted', payload);
    return {
      planCode: grantablePlan('plan.granted', data.planCode),
      startsAt: optionalDate('plan.granted', 'startsAt', data.startsAt),
      endsAt: optionalDate('plan.granted', 'endsAt', data.endsAt),
    };
  },
  render: ({ planCode, startsAt, endsAt }, { createdAt }) => {
    const later = startsAt !== null && createdAt !== undefined && Date.parse(startsAt) > createdAt.getTime();
    const from = later ? ` from ${formatDay(startsAt)}` : '';
    return {
      title: `Test plan added: ${PLANS[planCode].name}`,
      body: [
        {
          text: `An administrator gave your account ${PLANS[planCode].name} as a test${from}${endsAt ? `, ${untilPlanEnd(endsAt)}` : ''}. No payment is involved.`,
        },
      ],
      action: SEE_YOUR_PLAN,
    };
  },
  sample: { planCode: 'pro_sifu', startsAt: '2026-12-01T00:00:00.000Z', endsAt: '2026-12-31T00:00:00.000Z' },
};

/** "plan.revoked": to the account whose test or complimentary plan an admin ended (M08). */
const planRevoked: NotificationTemplate<{ planCode: PlanCode }> = {
  name: 'plan.revoked',
  parse(payload) {
    return { planCode: grantablePlan('plan.revoked', payloadObject('plan.revoked', payload).planCode) };
  },
  render: ({ planCode }) => ({
    title: `Test plan ended: ${PLANS[planCode].name}`,
    body: [
      {
        // A Student plan approves nobody, so only a Sifu plan speaks of approvals (DEFAULT D06/D08).
        text:
          PLANS[planCode].audience === 'sifu'
            ? `An administrator ended your test plan ${PLANS[planCode].name}. Every confirmed link stays confirmed and public; only new approvals above your plan's limit wait.`
            : `An administrator ended your test plan ${PLANS[planCode].name}. Your profile and every confirmed link stay as they are.`,
      },
    ],
    action: SEE_YOUR_PLAN,
  }),
  sample: { planCode: 'pro_sifu' },
};

/**
 * "pilot-access.closed": to the account whose pilot access request an admin closed without giving
 * the plan (M08 review round 2, recheck-5). The admin's reason stays in the audit log.
 */
const pilotAccessClosed: NotificationTemplate<{ planCode: PlanCode }> = {
  name: 'pilot-access.closed',
  parse(payload) {
    return { planCode: grantablePlan('pilot-access.closed', payloadObject('pilot-access.closed', payload).planCode) };
  },
  render: ({ planCode }) => ({
    title: 'Pilot access request closed',
    body: [
      {
        text: `An administrator closed your request for pilot access to ${PLANS[planCode].name} without giving the plan. Your plan has not changed and nothing is charged.`,
      },
    ],
    action: SEE_YOUR_PLAN,
  }),
  sample: { planCode: 'pro_sifu' },
};

// --- Account deletion (M07) -----------------------------------------------------------------------

/**
 * "account.deletion-requested": to every admin, when an account asks to be deleted from
 * /account/privacy (milestone M07). The payload holds the review case id only; /admin lists who
 * asked, for a session that proved the second factor.
 */
const accountDeletionRequested: NotificationTemplate<{ caseId: string }> = {
  name: 'account.deletion-requested',
  parse(payload) {
    const data = payloadObject('account.deletion-requested', payload);
    if (typeof data.caseId !== 'string' || !UUID.test(data.caseId)) {
      throw new NotificationDataError('account.deletion-requested', 'caseId must be a UUID');
    }
    return { caseId: data.caseId };
  },
  render: () => ({
    title: 'Account deletion requested',
    body: [
      {
        text: 'An account asked to be deleted. Carry the request out from the administration page: the account’s data is deleted, and relationships that others verified stay as historical records until the legal review.',
      },
    ],
    action: { label: 'See deletion requests', href: '/admin#deletion-requests' },
  }),
  sample: { caseId: '0190a5c0-0000-7000-8000-000000000002' },
};

/**
 * "place.missing": to every admin, when a member says their city or town is not in the GeoNames
 * extract (role replay 2026-11-25, P2-12; docs/adr/0071-cities-of-launch-countries.md). The payload
 * holds the place's name as typed and its country; nothing about who asked.
 */
const placeMissing: NotificationTemplate<{ name: string; countryCode: string }> = {
  name: 'place.missing',
  parse(payload) {
    const data = payloadObject('place.missing', payload);
    if (typeof data.name !== 'string' || data.name.length === 0 || data.name.length > 100) {
      throw new NotificationDataError('place.missing', 'name must be a string of 1 to 100 characters');
    }
    if (typeof data.countryCode !== 'string' || !/^[A-Z]{2}$/.test(data.countryCode)) {
      throw new NotificationDataError('place.missing', 'countryCode must be two capital letters');
    }
    return { name: data.name, countryCode: data.countryCode };
  },
  render: ({ name, countryCode }) => ({
    title: 'A city is missing',
    body: [
      {
        text: `A member could not find “${name}” (${countryName(countryCode) ?? countryCode}) in the city list. Places come from the GeoNames extract: add its country or lower its population floor in src/server/geo/geonames.ts, then run pnpm geo:extract and pnpm geo:load (admin guide, the GeoNames section).`,
      },
    ],
  }),
  sample: { name: 'Demo Town', countryCode: 'FR' },
};

/**
 * "lineage.missing": to every archivist and admin, when a member says their lineage is not in the
 * list of the teacher form (journey review 2026-11-26, P2-2; docs/adr/0080-add-a-teacher.md). The
 * payload holds the lineage's name as typed; nothing about who asked.
 */
const lineageMissing: NotificationTemplate<{ name: string }> = {
  name: 'lineage.missing',
  parse(payload) {
    const data = payloadObject('lineage.missing', payload);
    if (typeof data.name !== 'string' || data.name.length === 0 || data.name.length > 120) {
      throw new NotificationDataError('lineage.missing', 'name must be a string of 1 to 120 characters');
    }
    return { name: data.name };
  },
  render: ({ name }) => ({
    title: 'A lineage is missing',
    body: [
      {
        text: `A member naming their teacher could not find the lineage “${name}” in the list. If the record holds it, add it in the archive editor (Lineages, Create a lineage); the member can then choose it.`,
      },
    ],
  }),
  sample: { name: 'Demo Lineage of the North' },
};

// --- Teacher requests (M09) ---------------------------------------------------------------------

/**
 * What every relationship notification knows when it is shown. The row stores only the
 * relationship id (and the reason or role it was about); services/notifications.ts adds the rest
 * when the list is read: the other person's current primary name (never a copy kept in the
 * payload, so a renamed profile shows its new name and a removed one none), the lineage and the
 * relationship's current status, so a request answered since no longer offers to answer it.
 */
interface RelationshipNotice {
  relationshipId: string;
  /** Not stored: the other person's display name, null when it can no longer be shown. */
  other: NameData | null;
  /** Not stored: the lineage's name, null when unknown. */
  lineageName: string | null;
  /** Not stored: the relationship's status now. */
  status: string | null;
}

function relationshipNotice(template: string, payload: unknown): RelationshipNotice & { data: Record<string, unknown> } {
  const data = payloadObject(template, payload);
  if (typeof data.relationshipId !== 'string' || !UUID.test(data.relationshipId)) {
    throw new NotificationDataError(template, 'relationshipId must be a UUID');
  }
  const other = data.other === undefined || data.other === null ? null : optionalName(template, data.other);
  return {
    relationshipId: data.relationshipId,
    other,
    lineageName: typeof data.lineageName === 'string' && data.lineageName.length <= 200 ? data.lineageName : null,
    status: typeof data.status === 'string' ? data.status : null,
    data,
  };
}

/** The other person's name as a body segment, or a neutral stand-in. */
const who = (other: NameData | null, fallback: string): NotificationSegment => (other ? { name: other } : { text: fallback });
const inLineage = (lineageName: string | null) => (lineageName ? ` in ${lineageName}` : '');

const STUDENT_QUEUE = '/dashboard/students/requests';
const OWN_TEACHERS = '/dashboard/teachers';

/**
 * Review 2026-11-14 (DEFAULT D03): a link is shown publicly only when both people are public. A
 * notice written while an end was private says so (`shown: false` in its payload); an older row
 * has no flag and reads as before. Calm and factual: nothing is lost, the link is on the dashboard.
 */
const NOT_PUBLIC_YET =
  ' The link is confirmed but not public yet: it appears in the public lineage once both profiles are public (each person decides that with “Show my profile publicly”).';
const shownOf = (data: Record<string, unknown>) => data.shown !== false;

/**
 * "relationship.requested": to the teacher, when a student sends a request or sends it again. While
 * it waits it says when the training started (In scope 2 of M09): `trainingStart` is not stored
 * either, but read from the request's periods when the list is read ("April 2019"), so a corrected
 * request shows its corrected start; null when no start is recorded.
 */
const relationshipRequested: NotificationTemplate<RelationshipNotice & { resubmitted: boolean; trainingStart: string | null }> = {
  name: 'relationship.requested',
  parse(payload) {
    const { data, ...notice } = relationshipNotice('relationship.requested', payload);
    const trainingStart = typeof data.trainingStart === 'string' && data.trainingStart.length > 0 && data.trainingStart.length <= 40 ? data.trainingStart : null;
    return { ...notice, resubmitted: data.resubmitted === true, trainingStart };
  },
  render: ({ other, lineageName, status, resubmitted, trainingStart }) =>
    status === 'pending_teacher' || status === null
      ? {
          title: resubmitted ? 'Teacher request sent again' : 'New teacher request',
          body: [
            who(other, 'A student'),
            {
              text: `${resubmitted ? ' corrected their request and asks again' : ' asks you'} to confirm that you taught them${inLineage(lineageName)}.${
                trainingStart ? ` Training started: ${trainingStart}.` : ''
              }`,
            },
          ],
          action: { label: 'Answer the request', href: STUDENT_QUEUE },
        }
      : {
          title: resubmitted ? 'Teacher request sent again' : 'New teacher request',
          body: [
            who(other, 'A student'),
            {
              text: ` asked you to confirm that you taught them${inLineage(lineageName)}. ${
                status === 'withdrawn' ? 'They have since withdrawn the request.' : 'The request has already been answered.'
              }`,
            },
          ],
        },
  sample: {
    relationshipId: '0190a5c0-0000-7000-8000-000000000003',
    other: { value: 'Demo Student', lang: 'en' },
    lineageName: 'Demo Lineage A',
    status: 'pending_teacher',
    resubmitted: false,
    trainingStart: 'April 2019',
  },
};

/** "relationship.approved": to both people, when the teacher approves (the role says which side reads it). */
const relationshipApproved: NotificationTemplate<RelationshipNotice & { role: 'student' | 'teacher'; shown: boolean }> = {
  name: 'relationship.approved',
  parse(payload) {
    const { data, ...notice } = relationshipNotice('relationship.approved', payload);
    if (data.role !== 'student' && data.role !== 'teacher') throw new NotificationDataError('relationship.approved', 'role must be student or teacher');
    return { ...notice, role: data.role, shown: shownOf(data) };
  },
  render: ({ other, lineageName, role, shown }) =>
    role === 'student'
      ? {
          title: 'Teacher confirmed',
          body: [
            who(other, 'Your teacher'),
            { text: ` confirmed that they taught you${inLineage(lineageName)}.${shown ? ' The link is now public.' : `${NOT_PUBLIC_YET} You see it under Your teachers.`}` },
          ],
          // Role replay 2026-11-25 (P2-2): a link that is not public yet points to the one-tap choice.
          action: { label: shown ? 'See your teachers' : 'Make the link public', href: shown ? OWN_TEACHERS : `${OWN_TEACHERS}#teachers` },
        }
      : {
          title: 'Student confirmed',
          body: [
            { text: 'You confirmed ' },
            who(other, 'a student'),
            { text: ` as your student${inLineage(lineageName)}.${shown ? ' The link is now public.' : `${NOT_PUBLIC_YET} You see it under Student requests.`}` },
          ],
          // Whoever is still private, the student's row there says it and offers the one-tap choice when it is the teacher.
          action: { label: 'See your students', href: STUDENT_QUEUE },
        },
  sample: {
    relationshipId: '0190a5c0-0000-7000-8000-000000000004',
    other: { value: 'Demo Sifu', lang: 'en' },
    lineageName: 'Demo Lineage A',
    status: 'verified',
    role: 'student',
    shown: true,
  },
};

/** "relationship.rejected": to the student, with the neutral reason and a link to correct and send again. */
const relationshipRejected: NotificationTemplate<RelationshipNotice & { reason: string }> = {
  name: 'relationship.rejected',
  parse(payload) {
    const { data, ...notice } = relationshipNotice('relationship.rejected', payload);
    return { ...notice, reason: typeof data.reason === 'string' ? data.reason : 'details' };
  },
  render: ({ relationshipId, other, lineageName, status, reason }) => ({
    title: 'Teacher request not confirmed',
    body: [
      who(other, 'Your teacher'),
      { text: ` did not confirm your request${inLineage(lineageName)} as it was sent. Reason: ${rejectionReasonText(reason)}` },
      ...(status === 'rejected' || status === null ? [{ text: ' You can correct it and send it again.' }] : []),
    ],
    ...(status === 'rejected' || status === null
      ? { action: { label: 'Correct and send again', href: `/dashboard/teachers/new?resubmit=${relationshipId}` } }
      : {}),
  }),
  sample: {
    relationshipId: '0190a5c0-0000-7000-8000-000000000005',
    other: { value: 'Demo Sifu', lang: 'en' },
    lineageName: 'Demo Lineage A',
    status: 'rejected',
    reason: 'dates',
  },
};

/** "relationship.ended": to the other person, when the student or the teacher marks the training as ended. */
const relationshipEnded: NotificationTemplate<RelationshipNotice & { by: 'student' | 'teacher' }> = {
  name: 'relationship.ended',
  parse(payload) {
    const { data, ...notice } = relationshipNotice('relationship.ended', payload);
    if (data.by !== 'student' && data.by !== 'teacher') throw new NotificationDataError('relationship.ended', 'by must be student or teacher');
    return { ...notice, by: data.by };
  },
  render: ({ other, lineageName, by }) => ({
    title: 'Training marked as ended',
    body: [
      who(other, by === 'teacher' ? 'Your teacher' : 'Your student'),
      { text: ` marked your training${inLineage(lineageName)} as ended. The link stays on the record as historical.` },
    ],
    action: by === 'teacher' ? { label: 'See your teachers', href: OWN_TEACHERS } : { label: 'See your students', href: STUDENT_QUEUE },
  }),
  sample: {
    relationshipId: '0190a5c0-0000-7000-8000-000000000006',
    other: { value: 'Demo Sifu', lang: 'en' },
    lineageName: 'Demo Lineage A',
    status: 'verified',
    by: 'teacher',
  },
};

/**
 * "relationship.reminder" (role replay 2026-11-25, P2-1, ADR 0060): to the teacher, when the student
 * of a request that has waited 14 days or more sends a reminder. Plain and calm: no countdown.
 */
const relationshipReminder: NotificationTemplate<RelationshipNotice & { days: number | null }> = {
  name: 'relationship.reminder',
  parse(payload) {
    const { data, ...notice } = relationshipNotice('relationship.reminder', payload);
    const days = typeof data.days === 'number' && Number.isInteger(data.days) && data.days >= 0 && data.days < 100_000 ? data.days : null;
    return { ...notice, days };
  },
  render: ({ other, lineageName, status, days }) =>
    status === 'pending_teacher' || status === null
      ? {
          title: 'A student is still waiting for your answer',
          body: [
            who(other, 'A student'),
            { text: ` asked you${days !== null ? ` ${days} days ago` : ''} to confirm that you taught them${inLineage(lineageName)}. You can approve or decline the request.` },
          ],
          action: { label: 'Answer the request', href: STUDENT_QUEUE },
        }
      : {
          title: 'A student sent a reminder',
          body: [who(other, 'A student'), { text: ` sent a reminder about their request${inLineage(lineageName)}. The request has already been answered or withdrawn.` }],
        },
  sample: {
    relationshipId: '0190a5c0-0000-7000-8000-000000000007',
    other: { value: 'Demo Student', lang: 'en' },
    lineageName: 'Demo Lineage A',
    status: 'pending_teacher',
    days: 21,
  },
};

// --- Historical teachers and the review queue (M10a) --------------------------------------------

/**
 * "review.decided": to the student of a historical teacher claim, when the reviewers verify it,
 * refuse it or ask for more information. The reviewers' own words are on Your teachers.
 */
const reviewDecided: NotificationTemplate<RelationshipNotice & { decision: 'verified' | 'rejected' | 'needs_info'; shown: boolean }> = {
  name: 'review.decided',
  parse(payload) {
    const { data, ...notice } = relationshipNotice('review.decided', payload);
    if (data.decision !== 'verified' && data.decision !== 'rejected' && data.decision !== 'needs_info') {
      throw new NotificationDataError('review.decided', 'decision must be verified, rejected or needs_info');
    }
    return { ...notice, decision: data.decision, shown: shownOf(data) };
  },
  render: ({ other, lineageName, decision, shown }) =>
    decision === 'verified'
      ? {
          title: 'Historical teacher confirmed',
          body: [
            { text: 'The reviewers confirmed from your evidence that ' },
            who(other, 'your teacher'),
            {
              text: ` taught you${inLineage(lineageName)}.${
                shown
                  ? ' The link is now public.'
                  : ' The link is confirmed but not public yet: it appears in the public lineage once both profiles are public. Each person decides that with “Show my profile publicly”, and the record of a teacher whose death the reviewers could not establish stays private. You see the link under Your teachers.'
              }`,
            },
          ],
          action: { label: 'See your teachers', href: OWN_TEACHERS },
        }
      : decision === 'rejected'
        ? {
            title: 'Historical teacher claim not confirmed',
            body: [{ text: 'The reviewers could not confirm your claim about ' }, who(other, 'your teacher'), { text: `${inLineage(lineageName)} from the evidence sent.` }],
            action: { label: 'Read their reason', href: OWN_TEACHERS },
          }
        : {
            title: 'More information needed',
            body: [{ text: 'The reviewers of your claim about ' }, who(other, 'your teacher'), { text: `${inLineage(lineageName)} ask for more information.` }],
            action: { label: 'Read their question', href: OWN_TEACHERS },
          },
  sample: {
    relationshipId: '0190a5c0-0000-7000-8000-000000000007',
    other: { value: 'Demo Historical Teacher', lang: 'en' },
    lineageName: 'Demo Lineage A',
    status: 'verified',
    decision: 'verified',
    shown: true,
  },
};

function caseIdOf(template: string, payload: unknown): string {
  const data = payloadObject(template, payload);
  if (typeof data.caseId !== 'string' || !UUID.test(data.caseId)) throw new NotificationDataError(template, 'caseId must be a UUID');
  return data.caseId;
}

/** The kinds of case whose new cases the reviewers are told about (review.opened). */
const OPENED_KINDS = {
  historical_claim: { title: 'New historical teacher claim', body: 'A student sent a claim with evidence. It waits in the review queue.' },
  person_claim: { title: 'New profile claim', body: 'An invited teacher claimed the profile a student started for them. It waits in the review queue.' },
  instructor_verification: { title: 'New instructor verification', body: 'A Sifu sent evidence that they are an instructor. It waits in the review queue.' },
  profile_report: { title: 'New profile report', body: 'A member reported a profile. It waits in the review queue.' },
  // M15.
  organization_application: { title: 'New organization application', body: 'An organization applied to be listed. It waits in the review queue.' },
  // M25.
  succession_request: { title: 'New succession request', body: 'A nominated successor asked to take over an owner’s administration, with evidence. It waits in the review queue.' },
  lineage_report: { title: 'New lineage dispute report', body: 'A member reported a teaching relationship, with evidence. Nothing changed yet; it waits in the review queue.' },
  decision_appeal: { title: 'New appeal', body: 'A party appealed a decision. Another member of staff than the one who decided reviews it.' },
  record_proposal: { title: 'New archival record proposal', body: 'A member proposed a change to a shared archival record. It waits in the review queue.' },
  // ADR 0089: to the moderators and administrators, who make the first check.
  identity_report: { title: 'New impersonation report', body: 'A member says a profile is theirs and another account holds it. Nothing changed yet; a moderator checks it first.' },
} as const;
type OpenedKind = keyof typeof OPENED_KINDS;

/**
 * "review.opened": to the reviewers who decide a kind (archivists and administrators for claims
 * and instructor verifications, moderators and administrators for reports), when a case of that
 * kind is opened. No name: the case card shows the people to a session that proved the second
 * factor. Rows written before M10b carry no kind: they are historical claims.
 */
const reviewOpened: NotificationTemplate<{ caseId: string; kind: OpenedKind }> = {
  name: 'review.opened',
  parse(payload) {
    const caseId = caseIdOf('review.opened', payload);
    const kind = payloadObject('review.opened', payload).kind;
    if (kind !== undefined && !Object.hasOwn(OPENED_KINDS, kind as string)) throw new NotificationDataError('review.opened', 'kind must be a kind of case the reviewers open');
    return { caseId, kind: (kind as OpenedKind | undefined) ?? 'historical_claim' };
  },
  render: ({ caseId, kind }) => ({
    title: OPENED_KINDS[kind].title,
    body: [{ text: OPENED_KINDS[kind].body }],
    action: { label: 'Open the case', href: `/admin/review/${caseId}` },
  }),
  sample: { caseId: '0190a5c0-0000-7000-8000-000000000008', kind: 'historical_claim' },
};

/**
 * "review.updated": to the reviewer a case is assigned to, when a party adds evidence or a reply, or
 * withdraws; ADR 0067: or when a teacher answers the reviewers' question about a claim.
 */
type ReviewChange = 'evidence' | 'withdrawn' | 'confirmation' | 'vouch' | 'hold_lifted';
const REVIEW_CHANGES: readonly ReviewChange[] = ['evidence', 'withdrawn', 'confirmation', 'vouch', 'hold_lifted'];

/** ADR 0089: `vouch` (a voucher answered on an impersonation report), `hold_lifted` (its hold ran out). */
const reviewUpdated: NotificationTemplate<{ caseId: string; change: ReviewChange }> = {
  name: 'review.updated',
  parse(payload) {
    const caseId = caseIdOf('review.updated', payload);
    const change = payloadObject('review.updated', payload).change;
    return { caseId, change: REVIEW_CHANGES.includes(change as ReviewChange) ? (change as ReviewChange) : 'evidence' };
  },
  render: ({ caseId, change }) => ({
    title:
      change === 'withdrawn'
        ? 'Claim withdrawn'
        : change === 'confirmation'
          ? 'A teacher answered about a claim'
          : change === 'vouch'
            ? 'A voucher answered'
            : change === 'hold_lifted'
              ? 'A profile hold ended'
              : 'New evidence in your case',
    body: [
      {
        text:
          change === 'withdrawn'
            ? 'A claim assigned to you was withdrawn. The case is closed.'
            : change === 'confirmation'
              ? 'The teacher you asked answered whether the claim of a case assigned to you is their student’s. The answer is on the case.'
              : change === 'vouch'
                ? 'Someone asked to vouch in an impersonation report answered. The answer is on the case.'
                : change === 'hold_lifted'
                  ? 'The 30-day hold on a reported profile ended before a decision. The profile can change again; the report still waits for a decision.'
                  : 'A party added evidence or an answer to a case assigned to you.',
      },
    ],
    action: { label: 'Open the case', href: `/admin/review/${caseId}` },
  }),
  sample: { caseId: '0190a5c0-0000-7000-8000-000000000009', change: 'evidence' },
};

// --- Schools (M11) -------------------------------------------------------------------------------

/**
 * "school.submitted": to every moderator and administrator when a Sifu sends a school listing for
 * review, and to the assigned reviewer when the Sifu answers their question. No school name: the
 * case card shows it to a session that proved the second factor.
 */
const schoolSubmitted: NotificationTemplate<{ caseId: string }> = {
  name: 'school.submitted',
  parse: (payload) => ({ caseId: caseIdOf('school.submitted', payload) }),
  render: ({ caseId }) => ({
    title: 'School listing to review',
    body: [{ text: 'A Sifu sent a school listing for review. It waits in the review queue.' }],
    action: { label: 'Open the case', href: `/admin/review/${caseId}` },
  }),
  sample: { caseId: '0190a5c0-0000-7000-8000-00000000000a' },
};

/** "school.reviewed": to the Sifu who listed a school, when the reviewers approve it, return it to draft or ask a question. */
const schoolReviewed: NotificationTemplate<{ schoolId: string; decision: 'approved' | 'returned' | 'needs_info' }> = {
  name: 'school.reviewed',
  parse(payload) {
    const data = payloadObject('school.reviewed', payload);
    if (typeof data.schoolId !== 'string' || !UUID.test(data.schoolId)) throw new NotificationDataError('school.reviewed', 'schoolId must be a UUID');
    if (data.decision !== 'approved' && data.decision !== 'returned' && data.decision !== 'needs_info') {
      throw new NotificationDataError('school.reviewed', 'decision must be approved, returned or needs_info');
    }
    return { schoolId: data.schoolId, decision: data.decision };
  },
  render: ({ schoolId, decision }) => {
    const action = { label: decision === 'approved' ? 'See your school' : decision === 'returned' ? 'Read their reason' : 'Read their question', href: `/dashboard/schools/${schoolId}` };
    return decision === 'approved'
      ? { title: 'School listed', body: [{ text: 'The reviewers approved your school listing. Its pin is on the map while your plan includes a public pin.' }], action }
      : decision === 'returned'
        ? { title: 'School listing returned to draft', body: [{ text: 'The reviewers returned your school listing to draft. You can correct it and send it again.' }], action }
        : { title: 'More information needed', body: [{ text: 'The reviewers of your school listing ask for more information.' }], action };
  },
  sample: { schoolId: '0190a5c0-0000-7000-8000-00000000000b', decision: 'approved' },
};

// --- Invitations, profile claims, instructors and arbitration (M10b) -----------------------------

const CASE_PAGE = (caseId: string) => `/dashboard/cases/${caseId}`;

/**
 * "claim.decided": to the teacher who accepted an invitation, when the reviewers approve the
 * profile claim, refuse it or ask for more information, or when the student withdraws the request
 * it answered (closed). The reviewers' words are on the case page. `self`: a claim asked from a
 * public profile (ADR 0040), which answers no student's request; rows without it are invitations.
 */
const claimDecided: NotificationTemplate<{ caseId: string; decision: 'approved' | 'rejected' | 'needs_info' | 'closed'; self: boolean }> = {
  name: 'claim.decided',
  parse(payload) {
    const caseId = caseIdOf('claim.decided', payload);
    const object = payloadObject('claim.decided', payload);
    const decision = object.decision;
    if (decision !== 'approved' && decision !== 'rejected' && decision !== 'needs_info' && decision !== 'closed') {
      throw new NotificationDataError('claim.decided', 'decision must be approved, rejected, needs_info or closed');
    }
    if (object.self !== undefined && typeof object.self !== 'boolean') throw new NotificationDataError('claim.decided', 'self must be a boolean');
    return { caseId, decision, self: object.self === true };
  },
  render: ({ caseId, decision, self }) =>
    decision === 'approved'
      ? self
        ? {
            title: 'Profile claim approved',
            body: [{ text: 'The reviewers approved your claim: the profile is now yours. You can edit it, and choose whether it is shown publicly, in Your profile.' }],
            action: { label: 'Open your profile', href: '/dashboard/profile' },
          }
        : {
            title: 'Profile claim approved',
            body: [{ text: 'The reviewers approved your claim: the profile is now yours. The student who invited you waits for your answer to their request.' }],
            action: { label: 'Answer the request', href: STUDENT_QUEUE },
          }
      : decision === 'rejected'
        ? {
            title: 'Profile claim not approved',
            body: [{ text: self ? 'The reviewers could not confirm that the profile is yours. The profile stays as it was.' : 'The reviewers could not confirm that the profile is yours. The profile stays private.' }],
            action: { label: 'Read their reason', href: CASE_PAGE(caseId) },
          }
        : decision === 'needs_info'
          ? {
              title: 'More information needed',
              body: [{ text: 'The reviewers of your profile claim ask for more information.' }],
              action: { label: 'Read their question', href: CASE_PAGE(caseId) },
            }
          : {
              title: 'Profile claim closed',
              body: [{ text: 'The student withdrew the request your claim answered, so the claim is closed. Nothing was published.' }],
              action: { label: 'See the case', href: CASE_PAGE(caseId) },
            },
  sample: { caseId: '0190a5c0-0000-7000-8000-00000000000b', decision: 'approved', self: false },
};

/**
 * "invitation.claimed": to the student who invited a teacher, when the teacher accepts the
 * invitation (claimed), when the reviewers approve the claim (approved: the request now waits for
 * the teacher) or refuse it (refused: the student may invite again).
 */
const invitationClaimed: NotificationTemplate<RelationshipNotice & { stage: 'claimed' | 'approved' | 'refused' }> = {
  name: 'invitation.claimed',
  parse(payload) {
    const { data, ...notice } = relationshipNotice('invitation.claimed', payload);
    if (data.stage !== 'claimed' && data.stage !== 'approved' && data.stage !== 'refused') {
      throw new NotificationDataError('invitation.claimed', 'stage must be claimed, approved or refused');
    }
    return { ...notice, stage: data.stage };
  },
  render: ({ other, lineageName, stage }) =>
    stage === 'claimed'
      ? {
          title: 'Invitation accepted',
          body: [who(other, 'Your teacher'), { text: ` accepted your invitation${inLineage(lineageName)}. A reviewer checks the claim; then they answer your request.` }],
          action: { label: 'See your teachers', href: OWN_TEACHERS },
        }
      : stage === 'approved'
        ? {
            title: 'Teacher joined',
            body: [who(other, 'Your teacher'), { text: ` claimed their profile. Your request${inLineage(lineageName)} now waits for their answer.` }],
            action: { label: 'See your teachers', href: OWN_TEACHERS },
          }
        : {
            title: 'Profile claim not approved',
            body: [{ text: 'The reviewers could not confirm the claim to the profile of ' }, who(other, 'your teacher'), { text: '. You can send the invitation again.' }],
            action: { label: 'See your teachers', href: OWN_TEACHERS },
          },
  sample: {
    relationshipId: '0190a5c0-0000-7000-8000-00000000000c',
    other: { value: 'Demo Invited Sifu', lang: 'en' },
    lineageName: 'Demo Lineage A',
    status: 'awaiting_claim',
    stage: 'claimed',
  },
};

/** "instructor.decided": to a Sifu, when the reviewers verify them as an instructor, refuse or ask for more. */
const instructorDecided: NotificationTemplate<{ caseId: string; decision: 'verified' | 'rejected' | 'needs_info' }> = {
  name: 'instructor.decided',
  parse(payload) {
    const caseId = caseIdOf('instructor.decided', payload);
    const decision = payloadObject('instructor.decided', payload).decision;
    if (decision !== 'verified' && decision !== 'rejected' && decision !== 'needs_info') {
      throw new NotificationDataError('instructor.decided', 'decision must be verified, rejected or needs_info');
    }
    return { caseId, decision };
  },
  render: ({ decision }) => ({
    title: decision === 'verified' ? 'Instructor verified' : decision === 'rejected' ? 'Instructor verification not approved' : 'More information needed',
    body: [
      {
        text:
          decision === 'verified'
            ? 'The reviewers verified you as an instructor. Your profile now says “Instructor”.'
            : decision === 'rejected'
              ? 'The reviewers could not verify you as an instructor from the evidence sent. You can send new evidence.'
              : 'The reviewers of your instructor verification ask for more information.',
      },
    ],
    action: { label: decision === 'needs_info' ? 'Read their question' : 'See your instructor status', href: '/dashboard/instructor' },
  }),
  sample: { caseId: '0190a5c0-0000-7000-8000-00000000000d', decision: 'verified' },
};

const ARBITRATION_STAGES = ['opened', 'needs_info', 'kept', 'revoked'] as const;

/**
 * "relationship.arbitration": to both people of a relationship in arbitration (DEFAULT D19): when a
 * moderator sets it, asks for more, or decides. It shows the moderator's words and links to the
 * case page, where each party sends evidence.
 */
const relationshipArbitration: NotificationTemplate<RelationshipNotice & { caseId: string; stage: (typeof ARBITRATION_STAGES)[number]; reason: string }> = {
  name: 'relationship.arbitration',
  parse(payload) {
    const { data, ...notice } = relationshipNotice('relationship.arbitration', payload);
    const caseId = caseIdOf('relationship.arbitration', payload);
    if (!(ARBITRATION_STAGES as readonly unknown[]).includes(data.stage)) throw new NotificationDataError('relationship.arbitration', 'stage must be opened, needs_info, kept or revoked');
    if (typeof data.reason !== 'string' || data.reason.trim() === '' || data.reason.length > 2000) {
      throw new NotificationDataError('relationship.arbitration', 'reason must be a text of 1 to 2000 characters');
    }
    return { ...notice, caseId, stage: data.stage as (typeof ARBITRATION_STAGES)[number], reason: data.reason.trim() };
  },
  render: ({ other, lineageName, caseId, stage, reason }) => {
    const relation: NotificationSegment[] = [{ text: 'your relationship with ' }, who(other, 'the other person'), { text: inLineage(lineageName) }];
    return stage === 'opened'
      ? {
          title: 'Relationship in arbitration',
          body: [{ text: 'A moderator set ' }, ...relation, { text: ` in arbitration. Public pages show it as “Disputed”. Reason: ${reason}` }],
          action: { label: 'Send evidence', href: CASE_PAGE(caseId) },
        }
      : stage === 'needs_info'
        ? {
            title: 'More information needed',
            body: [{ text: 'The moderators handling ' }, ...relation, { text: ` ask for more information: ${reason}` }],
            action: { label: 'Send evidence', href: CASE_PAGE(caseId) },
          }
        : {
            title: stage === 'kept' ? 'Arbitration decided: the link stands' : 'Arbitration decided: the link is revoked',
            body: [
              { text: 'The moderators decided ' },
              ...relation,
              { text: stage === 'kept' ? `: it stands and is verified again. Reason: ${reason}` : `: it is revoked and leaves the public lineage. Reason: ${reason}` },
            ],
            action: { label: 'See the case', href: CASE_PAGE(caseId) },
          };
  },
  sample: {
    relationshipId: '0190a5c0-0000-7000-8000-00000000000e',
    other: { value: 'Demo Sifu', lang: 'en' },
    lineageName: 'Demo Lineage A',
    status: 'in_arbitration',
    caseId: '0190a5c0-0000-7000-8000-00000000000f',
    stage: 'opened',
    reason: 'Another member says the training dates are not right. Please send what shows when the training took place.',
  },
};

/** The templates whose payload names a relationship (services/notifications.ts enriches them). */
export const RELATIONSHIP_NOTIFICATIONS = [
  'relationship.requested',
  'relationship.approved',
  'relationship.rejected',
  'relationship.ended',
  'relationship.reminder',
  'review.decided',
  'invitation.claimed',
  'relationship.arbitration',
] as const;

// --- Organizations (M15) -------------------------------------------------------------------------

function uuidOf(template: string, key: string, payload: unknown): string {
  const value = payloadObject(template, payload)[key];
  if (typeof value !== 'string' || !UUID.test(value)) throw new NotificationDataError(template, `${key} must be a UUID`);
  return value;
}

const ORGANIZATION_PAGE = (organizationId: string) => `/dashboard/organization/${organizationId}`;

/**
 * "organization.reviewed": to the admins of an organization when the reviewers approve its
 * application, decline it or ask for more information. Approval lists the organization; it is not
 * a plan and verifies nobody (DEFAULT D04).
 */
const organizationReviewed: NotificationTemplate<{ organizationId: string; decision: 'approved' | 'declined' | 'needs_info' }> = {
  name: 'organization.reviewed',
  parse(payload) {
    const organizationId = uuidOf('organization.reviewed', 'organizationId', payload);
    const decision = payloadObject('organization.reviewed', payload).decision;
    if (decision !== 'approved' && decision !== 'declined' && decision !== 'needs_info') {
      throw new NotificationDataError('organization.reviewed', 'decision must be approved, declined or needs_info');
    }
    return { organizationId, decision };
  },
  render: ({ organizationId, decision }) => {
    const action = { label: decision === 'approved' ? 'Open your organization' : decision === 'declined' ? 'Read their reason' : 'Read their question', href: ORGANIZATION_PAGE(organizationId) };
    return decision === 'approved'
      ? { title: 'Organization approved', body: [{ text: 'The reviewers approved your organization’s application. Its public page is online. Approval is not a plan and verifies no teacher or relationship.' }], action }
      : decision === 'declined'
        ? { title: 'Organization application declined', body: [{ text: 'The reviewers declined your organization’s application. Their reason is on its page.' }], action }
        : { title: 'More information needed', body: [{ text: 'The reviewers of your organization’s application ask for more information.' }], action };
  },
  sample: { organizationId: '0190a5c0-0000-7000-8000-00000000000c', decision: 'approved' },
};

/** "organization.admin_added": to an account an organization's owner made one of its admins. */
const organizationAdminAdded: NotificationTemplate<{ organizationId: string }> = {
  name: 'organization.admin_added',
  parse: (payload) => ({ organizationId: uuidOf('organization.admin_added', 'organizationId', payload) }),
  render: ({ organizationId }) => ({
    title: 'You administer an organization',
    body: [{ text: 'An owner of an organization added you as one of its admins. You can manage its details from your dashboard.' }],
    action: { label: 'Open the organization', href: ORGANIZATION_PAGE(organizationId) },
  }),
  sample: { organizationId: '0190a5c0-0000-7000-8000-00000000000d' },
};

/** "organization.school_requested": to the account that listed a school, when an organization asks to link it. */
const organizationSchoolRequested: NotificationTemplate<{ linkId: string }> = {
  name: 'organization.school_requested',
  parse: (payload) => ({ linkId: uuidOf('organization.school_requested', 'linkId', payload) }),
  render: () => ({
    title: 'An organization asks to link your school',
    body: [{ text: 'An organization asks to list your school among its schools. Nothing changes until you accept; your school and its pin stay as they are either way.' }],
    action: { label: 'Answer the request', href: '/dashboard/schools#organizations' },
  }),
  sample: { linkId: '0190a5c0-0000-7000-8000-00000000000e' },
};

/** "organization.school_answered": to the admins of an organization, when a school accepts, refuses or ends a link. */
const organizationSchoolAnswered: NotificationTemplate<{ organizationId: string; decision: 'accepted' | 'refused' | 'ended' }> = {
  name: 'organization.school_answered',
  parse(payload) {
    const organizationId = uuidOf('organization.school_answered', 'organizationId', payload);
    const decision = payloadObject('organization.school_answered', payload).decision;
    if (decision !== 'accepted' && decision !== 'refused' && decision !== 'ended') {
      throw new NotificationDataError('organization.school_answered', 'decision must be accepted, refused or ended');
    }
    return { organizationId, decision };
  },
  render: ({ organizationId, decision }) => ({
    title: decision === 'accepted' ? 'A school accepted the link' : decision === 'refused' ? 'A school refused the link' : 'A school ended the link',
    body: [
      {
        text:
          decision === 'accepted'
            ? 'A school accepted your organization’s request: it is listed on your organization’s page now.'
            : decision === 'refused'
              ? 'A school refused your organization’s request. Nothing changed.'
              : 'A school ended its link with your organization. It is no longer listed on your organization’s page.',
      },
    ],
    action: { label: 'Open the organization', href: ORGANIZATION_PAGE(organizationId) },
  }),
  sample: { organizationId: '0190a5c0-0000-7000-8000-00000000000f', decision: 'accepted' },
};

/** "organization.member_left" (M24): to the admins of an organization, when a member ends their own membership. */
const organizationMemberLeft: NotificationTemplate<{ organizationId: string }> = {
  name: 'organization.member_left',
  parse: (payload) => ({ organizationId: uuidOf('organization.member_left', 'organizationId', payload) }),
  render: ({ organizationId }) => ({
    title: 'A member left the organization',
    body: [
      {
        text: 'A member ended their membership of your organization. It stays in the organization’s history; the organization’s rank and city for them and its teacher claims about them were removed. Their teachers and students did not change.',
      },
    ],
    action: { label: 'Open the organization', href: ORGANIZATION_PAGE(organizationId) },
  }),
  sample: { organizationId: '0190a5c0-0000-7000-8000-000000000024' },
};

/** "organization.membership_ended" (M24): to the account of a person whose membership an organization ended. */
const organizationMembershipEnded: NotificationTemplate<{ organizationId: string }> = {
  name: 'organization.membership_ended',
  parse: (payload) => ({ organizationId: uuidOf('organization.membership_ended', 'organizationId', payload) }),
  render: () => ({
    title: 'An organization ended your membership',
    body: [
      {
        text: 'An organization ended your membership. It stays in the organization’s history. Your teachers, your students and your profile did not change, and the organization’s rank and claims about you were removed.',
      },
    ],
    action: { label: 'See your memberships', href: '/dashboard/organization#memberships' },
  }),
  sample: { organizationId: '0190a5c0-0000-7000-8000-000000000025' },
};

// --- Events (M17) --------------------------------------------------------------------------------

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const EVENT_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

interface EventNoticeData {
  eventId: string;
  slug: string;
  title: string;
  /** The first day in the event's own zone, YYYY-MM-DD. */
  startDay: string;
}

function eventNotice(template: string, payload: unknown): EventNoticeData {
  const eventId = uuidOf(template, 'eventId', payload);
  const { slug, title, startDay } = payloadObject(template, payload);
  if (typeof slug !== 'string' || slug.length > 200 || !EVENT_SLUG.test(slug)) throw new NotificationDataError(template, 'slug must be an event slug');
  if (typeof title !== 'string' || title.length < 1 || title.length > 200) throw new NotificationDataError(template, 'title must be a short text');
  if (typeof startDay !== 'string' || !DAY_KEY.test(startDay)) throw new NotificationDataError(template, 'startDay must be YYYY-MM-DD');
  return { eventId, slug, title, startDay };
}

function eventDay(startDay: string): string {
  const [year, month, day] = startDay.split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1, day!)).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/**
 * "event.published" (DEFAULT M17, question 3): to a Premium Student whose established teacher
 * organizes or teaches at an event that was just published.
 */
const eventPublished: NotificationTemplate<EventNoticeData> = {
  name: 'event.published',
  parse: (payload) => eventNotice('event.published', payload),
  render: ({ slug, title, startDay }) => ({
    title: 'A teacher of yours has a new event',
    body: [{ text: `“${title}” starts on ${eventDay(startDay)}. One of your teachers organizes it or teaches at it.` }],
    action: { label: 'Open the event', href: `/events/${slug}` },
  }),
  sample: { eventId: '0190a5c0-0000-7000-8000-0000000000e1', slug: 'demo-seminar-sofia', title: 'Demo seminar in Sofia', startDay: '2027-03-13' },
};

/** "event.cancelled" (DEFAULT M17, question 3): the same students, when the organizer cancels it. */
const eventCancelled: NotificationTemplate<EventNoticeData> = {
  name: 'event.cancelled',
  parse: (payload) => eventNotice('event.cancelled', payload),
  render: ({ slug, title, startDay }) => ({
    title: 'An event was cancelled',
    body: [{ text: `“${title}”, planned for ${eventDay(startDay)}, was cancelled by its organizer.` }],
    action: { label: 'Open the event', href: `/events/${slug}` },
  }),
  sample: { eventId: '0190a5c0-0000-7000-8000-0000000000e2', slug: 'demo-camp-plovdiv', title: 'Demo summer camp', startDay: '2027-07-01' },
};

// --- Lifecycle notices (M18; docs/adr/0021-notices.md) -------------------------------------------
//
// Security notices are e-mailed always and never switched off (In scope 5). They say what changed
// and what to do if it was not you; never an IP address, a place or a device (plan §6.4).

const SECURITY_PAGE = { label: 'Open Security', href: '/account/security' } as const;
const NOT_YOU = 'If this was not you, reset your password from the sign-in page and check your two-factor authentication.';

function emptyPayload(template: string, payload: unknown): Record<string, never> {
  if (payload !== undefined && payload !== null && (typeof payload !== 'object' || Array.isArray(payload))) {
    throw new NotificationDataError(template, 'payload must be an object');
  }
  return {};
}

function securityNotice(name: string, title: string, text: string): NotificationTemplate<Record<string, never>> {
  return {
    name,
    parse: (payload) => emptyPayload(name, payload),
    render: () => ({ title, body: [{ text: `${text} ${NOT_YOU}` }], action: SECURITY_PAGE }),
    sample: {},
  };
}

/** "security.password-changed": the password was changed (Security) or reset through the e-mailed link. */
const securityPasswordChanged = securityNotice(
  'security.password-changed',
  'Your password was changed',
  'The password of your WingChunRoots account was changed.',
);
/** "security.two-factor-enabled": two-factor authentication was turned on. */
const securityTwoFactorEnabled = securityNotice(
  'security.two-factor-enabled',
  'Two-factor authentication turned on',
  'Two-factor authentication is now on for your account: signing in asks for a code from your authenticator app.',
);
/** "security.two-factor-disabled": two-factor authentication was turned off. */
const securityTwoFactorDisabled = securityNotice(
  'security.two-factor-disabled',
  'Two-factor authentication turned off',
  'Two-factor authentication is now off for your account: signing in asks only for your password.',
);
/** "security.backup-codes": new backup codes replaced the old ones. */
const securityBackupCodes = securityNotice(
  'security.backup-codes',
  'New backup codes',
  'New backup codes were made for your account. The earlier codes no longer work.',
);

/**
 * "security.email-changed": the account's e-mail address changed, to the new address and to the
 * old one (`side`). No address in the text: the old address reads that it no longer signs in.
 */
const securityEmailChanged: NotificationTemplate<{ side: 'old' | 'new' }> = {
  name: 'security.email-changed',
  parse(payload) {
    const side = payloadObject('security.email-changed', payload).side;
    if (side !== 'old' && side !== 'new') throw new NotificationDataError('security.email-changed', 'side must be old or new');
    return { side };
  },
  render: ({ side }) => ({
    title: 'E-mail address changed',
    body: [
      {
        text:
          side === 'new'
            ? `This is now the e-mail address of your WingChunRoots account. ${NOT_YOU}`
            : `The e-mail address of your WingChunRoots account was changed, and this address no longer signs in. ${NOT_YOU}`,
      },
    ],
    action: SECURITY_PAGE,
  }),
  sample: { side: 'new' },
};

function anyPlan(template: string, key: string, value: unknown): PlanCode {
  if (typeof value !== 'string' || !(PLAN_CODES as readonly string[]).includes(value)) throw new NotificationDataError(template, `${key} must be a plan`);
  return value as PlanCode;
}

function requiredDate(template: string, key: string, value: unknown): string {
  const date = optionalDate(template, key, value);
  if (date === null) throw new NotificationDataError(template, `${key} must be a date`);
  return date;
}

interface PlanEndNotice {
  grantId: string;
  planCode: PlanCode;
  endsAt: string;
  /** The free plan the account has after the end (its account type when the job ran). */
  nextPlanCode: PlanCode;
  /** M22: a paid subscription (test mode) cancelled at its period end, not a pilot grant. */
  paid?: boolean;
}

function planEndNotice(template: string, payload: unknown): PlanEndNotice {
  const data = payloadObject(template, payload);
  return {
    grantId: uuidOf(template, 'grantId', payload),
    planCode: grantablePlan(template, data.planCode),
    endsAt: requiredDate(template, 'endsAt', data.endsAt),
    nextPlanCode: anyPlan(template, 'nextPlanCode', data.nextPlanCode),
    ...(data.paid === true ? { paid: true } : {}),
  };
}

/** What stays after a plan ends (D06, D08): said the same way before and after the end. */
function whatStays(planCode: PlanCode, next: PlanCode): string {
  return PLANS[planCode].audience === 'sifu'
    ? `Every confirmed link stays confirmed and public, and nothing you added is deleted: your schools stay listed and your photos and events stay. New approvals, photos and events follow the limits of ${PLANS[next].name}.`
    : `Your profile, your photos and every confirmed link stay as they are. New photos follow the limits of ${PLANS[next].name}.`;
}

/**
 * "plan.expiring" (M18, In scope 5): once per grant, when the daily job finds that it ends within 7
 * days. The date and what stays; never a countdown (CLAUDE.md §11).
 */
const planExpiring: NotificationTemplate<PlanEndNotice> = {
  name: 'plan.expiring',
  parse: (payload) => planEndNotice('plan.expiring', payload),
  render: ({ planCode, endsAt, nextPlanCode, paid }) =>
    paid
      ? {
          title: `Your plan has an end date: ${PLANS[planCode].name}`,
          body: [{ text: `You cancelled ${PLANS[planCode].name}, so it does not renew. It runs until ${formatDay(endsAt)}. After that your account has ${PLANS[nextPlanCode].name}. ${whatStays(planCode, nextPlanCode)} You can resume it before then.` }],
          action: SEE_YOUR_BILLING,
        }
      : {
          title: `Your test plan has an end date: ${PLANS[planCode].name}`,
          body: [{ text: `Your test plan ${PLANS[planCode].name} runs ${untilPlanEnd(endsAt)}. After that your account has ${PLANS[nextPlanCode].name}. ${whatStays(planCode, nextPlanCode)}` }],
          action: SEE_YOUR_PLAN,
        },
  sample: { grantId: '0190a5c0-0000-7000-8000-0000000000f1', planCode: 'pro_sifu', endsAt: '2027-01-01T00:00:00.000Z', nextPlanCode: 'free_sifu' },
};

/** "plan.expired" (M18, In scope 5): once per grant, after its end. */
const planExpired: NotificationTemplate<PlanEndNotice> = {
  name: 'plan.expired',
  parse: (payload) => planEndNotice('plan.expired', payload),
  render: ({ planCode, endsAt, nextPlanCode, paid }) =>
    paid
      ? {
          title: `Plan ended: ${PLANS[planCode].name}`,
          body: [{ text: `Your cancelled plan ${PLANS[planCode].name} ran until ${formatDay(endsAt)}. Your account now has ${PLANS[nextPlanCode].name}. ${whatStays(planCode, nextPlanCode)}` }],
          action: SEE_YOUR_BILLING,
        }
      : {
          title: `Test plan ended: ${PLANS[planCode].name}`,
          body: [{ text: `Your test plan ${PLANS[planCode].name} ran ${untilPlanEnd(endsAt)}. Your account now has ${PLANS[nextPlanCode].name}. ${whatStays(planCode, nextPlanCode)}` }],
          action: SEE_YOUR_PLAN,
        },
  sample: { grantId: '0190a5c0-0000-7000-8000-0000000000f2', planCode: 'premium_student', endsAt: '2027-01-01T00:00:00.000Z', nextPlanCode: 'free_student' },
};

/** The features whose limit sends a notice (DEFAULT M18, question 2): students (D06), photos (D07), events (M17). */
export const LIMIT_FEATURES = ['approve_students', 'photos', 'events'] as const satisfies readonly FeatureKey[];
export type LimitFeature = (typeof LIMIT_FEATURES)[number];
const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

interface LimitReached {
  feature: LimitFeature;
  planCode: PlanCode;
  limit: number;
  /** The lowest plan that allows more (the upgrade prompt of M08), or null when none does. */
  upgradeTo: PlanCode | null;
  /** The month (UTC) of the notice: one per feature and month. */
  month: string;
}

/**
 * "limit.reached" (DEFAULT M18, question 2): in the dashboard only, once per feature and month,
 * when an action meets a real limit of the plan (a quota, never a feature the plan lacks). The
 * prompt of M08: only benefits with availability 'now' (upgradeBenefits), led by the one that was
 * hit, and how to ask for pilot access; nothing is charged, and nothing presses for time (CLAUDE.md §11).
 */
const limitReached: NotificationTemplate<LimitReached> = {
  name: 'limit.reached',
  parse(payload) {
    const data = payloadObject('limit.reached', payload);
    if (typeof data.feature !== 'string' || !(LIMIT_FEATURES as readonly string[]).includes(data.feature)) {
      throw new NotificationDataError('limit.reached', 'feature must be one with a limit');
    }
    if (typeof data.limit !== 'number' || !Number.isInteger(data.limit) || data.limit < 0) throw new NotificationDataError('limit.reached', 'limit must be a whole number');
    if (typeof data.month !== 'string' || !MONTH_KEY.test(data.month)) throw new NotificationDataError('limit.reached', 'month must be YYYY-MM');
    return {
      feature: data.feature as LimitFeature,
      planCode: anyPlan('limit.reached', 'planCode', data.planCode),
      limit: data.limit,
      upgradeTo: data.upgradeTo === null || data.upgradeTo === undefined ? null : anyPlan('limit.reached', 'upgradeTo', data.upgradeTo),
      month: data.month,
    };
  },
  render: ({ feature: key, planCode, upgradeTo }) => {
    const f = feature(key);
    const own = f.values[planCode].label;
    const benefits = upgradeTo ? upgradeBenefits(planCode, upgradeTo, key) : [];
    const offer =
      upgradeTo && benefits.length > 0
        ? ` ${PLANS[upgradeTo].name} gives ${benefits.map((b) => `${b.label}: ${b.to}`).join('; ')}. During the pilot you can ask an administrator for it; nothing is charged.`
        : '';
    return {
      title: `Plan limit reached: ${f.label}`,
      // ADR 0044: a plan without any of it (Free Student's gallery: "Profile photo only") has no
      // limit to reach, only what it includes.
      body: [
        {
          text: `${PLANS[planCode].name} includes ${own.charAt(0).toLowerCase()}${own.slice(1)}${f.values[planCode].limit === 0 ? '' : ', and that limit is reached'}. Nothing you already have changes.${offer}`,
        },
      ],
      action: upgradeTo ? { label: 'Compare plans', href: '/plans' } : SEE_YOUR_PLAN,
    };
  },
  sample: { feature: 'events', planCode: 'pro_sifu', limit: 2, upgradeTo: null, month: '2027-03' },
};

/**
 * What staff can remove with a reason (M18, In scope 5): an event, a profile or gallery photo, a
 * school's photo; ADR 0052: an organization's logo or banner; M19: an entry of a training passport; ADR 0047: a link of a featured profile; ADR 0050: a video of a profile; ADR 0100: a book or article.
 */
export const REMOVED_CONTENT = ['event', 'photo', 'school_photo', 'organization_photo', 'passport_entry', 'profile_link', 'profile_video', 'bibliography_entry', 'bibliography_cover'] as const;
type RemovedContent = (typeof REMOVED_CONTENT)[number];
const REMOVED_LABEL: Record<RemovedContent, { what: string; action: { label: string; href: string } }> = {
  event: { what: 'One of your events', action: { label: 'See your events', href: '/dashboard/events' } },
  photo: { what: 'One of your photos', action: { label: 'See your photos', href: '/dashboard/photos' } },
  school_photo: { what: 'A photo of your school', action: { label: 'See your schools', href: '/dashboard/schools' } },
  // ADR 0052: the logo or the banner of an organization.
  organization_photo: { what: 'An image of your organization', action: { label: 'See your organizations', href: '/dashboard/organization' } },
  passport_entry: { what: 'An entry of your training passport', action: { label: 'Open your passport', href: '/dashboard/passport' } },
  // ADR 0047: a link of a featured profile.
  profile_link: { what: 'A link on your profile', action: { label: 'Edit your profile', href: '/dashboard/profile' } },
  // ADR 0050: an embedded video of a profile.
  profile_video: { what: 'A video on your profile', action: { label: 'Edit your profile', href: '/dashboard/profile' } },
  // ADR 0100: a work of the books and articles catalogue the account entered.
  bibliography_entry: { what: 'A book or article you entered', action: { label: 'Edit your profile', href: '/dashboard/profile' } },
  bibliography_cover: { what: 'The cover picture of a book or article you entered', action: { label: 'Edit your profile', href: '/dashboard/profile' } },
};

/**
 * "content.removed" (M18, In scope 5): to the owner, when staff with a verified second factor
 * remove their content with a reason. The reason is the staff's words to the owner; no name of
 * the staff member. A statement of reasons is never switched off (category `account`).
 */
const contentRemoved: NotificationTemplate<{ content: RemovedContent; reason: string; title: string | null }> = {
  name: 'content.removed',
  parse(payload) {
    const data = payloadObject('content.removed', payload);
    if (typeof data.content !== 'string' || !(REMOVED_CONTENT as readonly string[]).includes(data.content)) {
      throw new NotificationDataError('content.removed', 'content must be an event or a photo');
    }
    if (typeof data.reason !== 'string' || data.reason.trim() === '' || data.reason.length > 1000) throw new NotificationDataError('content.removed', 'reason must be a text');
    const title = typeof data.title === 'string' && data.title.trim() !== '' && data.title.length <= 200 ? data.title.trim() : null;
    return { content: data.content as RemovedContent, reason: data.reason.trim(), title };
  },
  render: ({ content, reason, title }) => ({
    title: 'Removed by the moderators',
    body: [
      {
        text: `${content === 'event' && title ? `Your event “${title}”` : REMOVED_LABEL[content].what} was removed by the WingChunRoots moderators. Their reason: “${reason}”`,
      },
    ],
    action: REMOVED_LABEL[content].action,
  }),
  sample: { content: 'event', reason: 'The date and the place do not match the poster.', title: 'Demo seminar in Sofia' },
};

/**
 * "profile.taken-down" and "profile.restored" (review 2026-11, docs/adr/0030-takedown-suspension-erasure.md):
 * to the owner of a profile when staff with a verified second factor take it off the public pages
 * with a reason, and when they put it back. The reason is the staff's words to the owner; no name
 * of the staff member and none of a reporter. A statement of reasons is never switched off
 * (category `account`).
 */
const profileTakenDown: NotificationTemplate<{ reason: string }> = {
  name: 'profile.taken-down',
  parse(payload) {
    const data = payloadObject('profile.taken-down', payload);
    if (typeof data.reason !== 'string' || data.reason.trim() === '' || data.reason.length > 1000) throw new NotificationDataError('profile.taken-down', 'reason must be a text');
    return { reason: data.reason.trim() };
  },
  render: ({ reason }) => ({
    title: 'Your profile is hidden',
    body: [
      { text: `The WingChunRoots moderators took your profile off the public pages. Their reason: “${reason}”` },
      { text: 'You and the people involved in your links can still open it. Write to us if you think this is a mistake.' },
    ],
    action: { label: 'Open your profile', href: '/dashboard/profile' },
  }),
  sample: { reason: 'The photo and the biography do not match the person named.' },
};

const profileRestored: NotificationTemplate<{ visible: boolean }> = {
  name: 'profile.restored',
  parse(payload) {
    const data = payloadObject('profile.restored', payload);
    if (typeof data.visible !== 'boolean') throw new NotificationDataError('profile.restored', 'visible must be true or false');
    return { visible: data.visible };
  },
  render: ({ visible }) => ({
    title: 'Your profile is back',
    body: [
      {
        text: visible
          ? 'The WingChunRoots moderators lifted the hold on your profile. It is on the public pages again.'
          : 'The WingChunRoots moderators lifted the hold on your profile. It stays private, as you chose; you can show it publicly from your profile page.',
      },
    ],
    action: { label: 'Open your profile', href: '/dashboard/profile' },
  }),
  sample: { visible: true },
};

// --- Training passport (M19; docs/adr/0022-passport.md) ---------------------------------------------

/** The kinds of entry a teacher writes (M19, In scope 2); a certificate is the student's own. */
export const PASSPORT_WRITTEN_KINDS = ['rank', 'exam', 'skill', 'attendance'] as const;
type PassportWrittenKind = (typeof PASSPORT_WRITTEN_KINDS)[number];
const PASSPORT_KIND_WORDS: Record<PassportWrittenKind, string> = {
  rank: 'a rank',
  exam: 'an examination',
  skill: 'a form or skill',
  attendance: 'your attendance at an event',
};

interface PassportNoticeData {
  kind: PassportWrittenKind;
  /** The rank, the awarded rank, the form or skill, or the event's title, as written. */
  title: string;
}

function passportNotice(template: string, payload: unknown): PassportNoticeData {
  const { kind, title } = payloadObject(template, payload);
  if (typeof kind !== 'string' || !(PASSPORT_WRITTEN_KINDS as readonly string[]).includes(kind)) throw new NotificationDataError(template, 'kind must be a kind of passport entry');
  if (typeof title !== 'string' || title.trim() === '' || title.length > 200) throw new NotificationDataError(template, 'title must be a short text');
  return { kind: kind as PassportWrittenKind, title: title.trim() };
}

/**
 * "passport.entry-added" (M19, In scope 2): to the student, when a teacher or an organization's
 * admin records a rank, an examination, a form or skill, or attendance at an event. The student
 * decides whether it is public.
 */
const passportEntryAdded: NotificationTemplate<PassportNoticeData> = {
  name: 'passport.entry-added',
  parse: (payload) => passportNotice('passport.entry-added', payload),
  render: ({ kind, title }) => ({
    title: 'New in your training passport',
    // A teacher or an organization's admin: the notice names neither, so it is right for both.
    body: [{ text: `Your teacher or organization recorded ${PASSPORT_KIND_WORDS[kind]}: “${title}”. You choose whether it shows on your profile.` }],
    action: { label: 'Open your passport', href: '/dashboard/passport' },
  }),
  sample: { kind: 'rank', title: 'Demo second level' },
};

/**
 * "passport.correction" (M19, In scope 2): to whoever wrote an entry, when the student proposes a
 * correction. The proposal itself is read in the dashboard, never in the notice or its e-mail.
 */
const passportCorrection: NotificationTemplate<PassportNoticeData> = {
  name: 'passport.correction',
  parse: (payload) => passportNotice('passport.correction', payload),
  render: ({ kind, title }) => ({
    title: 'A student proposes a correction',
    body: [{ text: `A student of yours proposes a correction to ${PASSPORT_KIND_WORDS[kind]} you recorded: “${title}”.` }],
    action: { label: 'Open your students', href: '/dashboard/students' },
  }),
  sample: { kind: 'exam', title: 'Demo first level' },
};

/** An event's title, as written (any script; quoted in the text). */
function eventTitleOf(template: string, value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 200) throw new NotificationDataError(template, 'title must be a short text');
  return value.trim();
}

/**
 * "passport.attendance-claimed" (ADR 0046): to the Sifu who organized an event, or the admins of the
 * organizing organization, when a student says they attended it. The student is named only in the
 * dashboard, never in the notice or its e-mail.
 */
const passportAttendanceClaimed: NotificationTemplate<{ title: string }> = {
  name: 'passport.attendance-claimed',
  parse: (payload) => ({ title: eventTitleOf('passport.attendance-claimed', payloadObject('passport.attendance-claimed', payload).title) }),
  render: ({ title }) => ({
    title: 'A student says they attended your event',
    body: [{ text: `A student asks you to confirm they attended “${title}”. It shows in their passport only once you confirm it.` }],
    action: { label: 'Open attendance requests', href: '/dashboard/events/attendance' },
  }),
  sample: { title: 'Demo seminar: Chum Kiu in Sofia' },
};

/**
 * "passport.attendance-decided" (ADR 0046): to the student, when the organizer confirms or refuses
 * the attendance they claimed.
 */
const passportAttendanceDecided: NotificationTemplate<{ title: string; approved: boolean }> = {
  name: 'passport.attendance-decided',
  parse: (payload) => {
    const data = payloadObject('passport.attendance-decided', payload);
    if (typeof data.approved !== 'boolean') throw new NotificationDataError('passport.attendance-decided', 'approved must be true or false');
    return { title: eventTitleOf('passport.attendance-decided', data.title), approved: data.approved };
  },
  render: ({ title, approved }) => ({
    title: approved ? 'Your attendance is confirmed' : 'Your attendance was not confirmed',
    body: [
      {
        text: approved
          ? `The organizer confirmed you attended “${title}”. It is in your training passport now, and you choose whether it shows on your profile.`
          : `The organizer did not confirm you attended “${title}”, so it is not in your passport. If you think this is a mistake, ask the organizer directly.`,
      },
    ],
    action: { label: 'Open your passport', href: '/dashboard/passport' },
  }),
  sample: { title: 'Demo seminar: Chum Kiu in Sofia', approved: true },
};

// --- The kung fu family (ADR 0048) -----------------------------------------------------------------

interface FamilyDigest {
  /** The ISO week, "2026-W47". */
  week: string;
  /** Public students who joined under the account's teachers in the last 7 days. */
  joined: number;
  /** People the account follows who have a new public rank. */
  ranks: number;
}

function countOf(template: string, key: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100_000) throw new NotificationDataError(template, `${key} must be a count`);
  return value;
}

const classmates = (n: number) => (n === 1 ? 'A new classmate' : `${n} new classmates`);
const followed = (n: number) => (n === 1 ? '1 person you follow has' : `${n} people you follow have`);

/**
 * "family.digest" (ADR 0048): the weekly digest of the kung fu family. Counts only, never a name:
 * the family page names them when it is opened, so someone who has since become private is never
 * named in a stored notice or an e-mail.
 */
const familyDigest: NotificationTemplate<FamilyDigest> = {
  name: 'family.digest',
  parse(payload) {
    const data = payloadObject('family.digest', payload);
    if (typeof data.week !== 'string' || !/^\d{4}-W\d{2}$/.test(data.week)) throw new NotificationDataError('family.digest', 'week must be an ISO week');
    return { week: data.week, joined: countOf('family.digest', 'joined', data.joined), ranks: countOf('family.digest', 'ranks', data.ranks) };
  },
  render: ({ joined, ranks }) => {
    const parts: string[] = [];
    if (joined > 0) parts.push(`${classmates(joined)} joined under your teachers this week.`);
    if (ranks > 0) parts.push(`${followed(ranks)} a new rank.`);
    if (parts.length === 0) parts.push('Nothing new in your kung fu family this week.');
    return {
      title: 'This week in your kung fu family',
      body: [{ text: `${parts.join(' ')} See who on your family page.` }],
      action: { label: 'Open your kung fu family', href: '/dashboard/family' },
    };
  },
  sample: { week: '2026-W47', joined: 2, ranks: 1 },
};

// --- School activity checks (M20; docs/adr/0023-school-activity.md) -------------------------------

/** What a school activity notice carries: the school by id and name, and its dates (no point, no contact). */
interface SchoolActivityNotice {
  schoolId: string;
  /** The school's name as listed (any script; quoted in the text). */
  name: string;
  /** When its listing account last edited or confirmed it. */
  lastActivityAt: string;
  /**
   * Whether the public saw it on the map when the notice was written. False for a listing whose
   * account lacks Professional Sifu (DEFAULT D18): it is never told that it leaves the map. A
   * payload without it is read as true.
   */
  onMap: boolean;
}

function schoolActivityNotice(template: string, payload: unknown): SchoolActivityNotice {
  const data = payloadObject(template, payload);
  if (typeof data.name !== 'string' || data.name.trim() === '' || data.name.length > 200) throw new NotificationDataError(template, 'name must be a short text');
  if (data.onMap !== undefined && typeof data.onMap !== 'boolean') throw new NotificationDataError(template, 'onMap must be true or false');
  return {
    schoolId: uuidOf(template, 'schoolId', payload),
    name: data.name.trim(),
    lastActivityAt: requiredDate(template, 'lastActivityAt', data.lastActivityAt),
    onMap: data.onMap !== false,
  };
}

/**
 * "school.activity-awaiting" (M20; specification §7.3, DEFAULT D17): once per school and period
 * without activity, when the daily job finds that its listing account has not edited or confirmed
 * it for 90 days. To that account, which can confirm it, and to the admins of the organizations the
 * school accepted a link from (`organizationId`), who are told only. A calm request with the date by
 * which to answer; never a countdown, a warning sign or blame (CLAUDE.md §11).
 */
const schoolActivityAwaiting: NotificationTemplate<SchoolActivityNotice & { confirmBy: string; organizationId: string | null }> = {
  name: 'school.activity-awaiting',
  parse(payload) {
    const data = payloadObject('school.activity-awaiting', payload);
    return {
      ...schoolActivityNotice('school.activity-awaiting', payload),
      confirmBy: requiredDate('school.activity-awaiting', 'confirmBy', data.confirmBy),
      organizationId: data.organizationId === undefined || data.organizationId === null ? null : uuidOf('school.activity-awaiting', 'organizationId', payload),
    };
  },
  render: ({ schoolId, name, lastActivityAt, confirmBy, organizationId, onMap }) =>
    organizationId
      ? {
          title: 'A school of your organization: listing to confirm',
          body: [
            {
              text: `The listing of “${name}” was last edited or confirmed on ${formatDay(lastActivityAt)}. Its Sifu has been asked to confirm that it is current. You do not need to do anything; if it is not confirmed by about ${formatDay(confirmBy)}, it is no longer shown on the public map and list until its Sifu confirms it. Nothing is deleted.`,
            },
          ],
          action: { label: 'See your organization', href: ORGANIZATION_PAGE(organizationId) },
        }
      : {
          title: 'Is your school listing still current?',
          body: [
            {
              text: onMap
                ? `The listing of “${name}” was last edited or confirmed on ${formatDay(lastActivityAt)}. If the school still trains, press “This listing is current” on its page, or change its details. If it is not confirmed by about ${formatDay(confirmBy)}, it is no longer shown on the public map and list until you confirm it. Nothing is deleted, and signing in alone does not count as a confirmation.`
                : `The listing of “${name}” was last edited or confirmed on ${formatDay(lastActivityAt)}. If the school still trains, press “This listing is current” on its page, or change its details. It is not on the public map now, because a public pin needs Professional Sifu; your confirmation is recorded either way. Nothing is deleted, and signing in alone does not count as a confirmation.`,
            },
          ],
          action: { label: 'Confirm the listing', href: `/dashboard/schools/${schoolId}` },
        },
  sample: { schoolId: '0190a5c0-0000-7000-8000-0000000000c1', name: 'Demo Wing Chun Hall', lastActivityAt: '2026-08-03T09:00:00.000Z', confirmBy: '2026-11-16T09:00:00.000Z', organizationId: null, onMap: true },
};

/**
 * "school.activity-hidden" (M20; specification §7.3, DEFAULT D17, D18): once per school and period
 * without activity, to its listing account, when the daily job takes the pin and the listing off
 * the public map and list on day 105. What happened, that nothing is deleted and how to show it again.
 */
const schoolActivityHidden: NotificationTemplate<SchoolActivityNotice> = {
  name: 'school.activity-hidden',
  parse: (payload) => schoolActivityNotice('school.activity-hidden', payload),
  render: ({ schoolId, name, lastActivityAt, onMap }) =>
    onMap
      ? {
          title: 'Your school listing is not shown for now',
          body: [
            {
              text: `The listing of “${name}” was last edited or confirmed on ${formatDay(lastActivityAt)}, so it is no longer shown on the public map and list. Nothing is deleted. To show it again, press “This listing is current” on its page, or change its details; the pin returns while your plan includes a public pin.`,
            },
          ],
          action: { label: 'Show it again', href: `/dashboard/schools/${schoolId}` },
        }
      : {
          title: 'Your school listing is marked as not current',
          body: [
            {
              text: `The listing of “${name}” was last edited or confirmed on ${formatDay(lastActivityAt)}, so it is marked as not current. It was not on the public map, because a public pin needs Professional Sifu. Nothing is deleted. To mark it current, press “This listing is current” on its page, or change its details.`,
            },
          ],
          action: { label: 'Confirm the listing', href: `/dashboard/schools/${schoolId}` },
        },
  sample: { schoolId: '0190a5c0-0000-7000-8000-0000000000c2', name: 'Demo Wing Chun Hall', lastActivityAt: '2026-07-01T09:00:00.000Z', onMap: true },
};

// --- Trial lessons (M21; docs/adr/0024-trial-lessons.md) ------------------------------------------

/** What a trial lesson notice carries: the school by id, slug and name, the inquiry by id. No sender, no contact. */
interface TrialNotice {
  schoolId: string;
  inquiryId: string;
  /** The school's name as listed (any script; quoted in the text). */
  name: string;
}

function trialNotice(template: string, payload: unknown): TrialNotice {
  const data = payloadObject(template, payload);
  if (typeof data.name !== 'string' || data.name.trim() === '' || data.name.length > 200) throw new NotificationDataError(template, 'name must be a short text');
  return { schoolId: uuidOf(template, 'schoolId', payload), inquiryId: uuidOf(template, 'inquiryId', payload), name: data.name.trim() };
}

/** The school's short reply or reason: at most 500 characters, or null. */
function trialText(template: string, value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.trim() === '' || value.length > 500) throw new NotificationDataError(template, 'the reply must be a short text');
  return value.trim();
}

const TRIAL_INBOX = (schoolId: string) => `/dashboard/schools/${schoolId}/inquiries`;
const OWN_TRIAL_REQUESTS = '/dashboard/trial-lessons';

/**
 * "school.trial-requested" (M21): to the school's listing account and to the admins of the
 * organizations the school accepted a link from, when a signed-in adult asks for a trial lesson.
 * The sender's name and contact are only in the inbox, never in the notice or its e-mail.
 */
const schoolTrialRequested: NotificationTemplate<TrialNotice> = {
  name: 'school.trial-requested',
  parse: (payload) => trialNotice('school.trial-requested', payload),
  render: ({ schoolId, name }) => ({
    title: 'A trial lesson request',
    body: [{ text: `Someone asked for a trial lesson at “${name}”. Their name, the contact they chose and their message are in the school’s requests.` }],
    action: { label: 'Open the requests', href: TRIAL_INBOX(schoolId) },
  }),
  sample: { schoolId: '0190a5c0-0000-7000-8000-0000000000d1', inquiryId: '0190a5c0-0000-7000-8000-0000000000d2', name: 'Demo Wing Chun Hall' },
};

/** "school.trial-answered" (M21): to the sender, when the school marks the request answered, with its reply. */
const schoolTrialAnswered: NotificationTemplate<TrialNotice & { reply: string | null }> = {
  name: 'school.trial-answered',
  parse(payload) {
    const data = payloadObject('school.trial-answered', payload);
    return { ...trialNotice('school.trial-answered', payload), reply: trialText('school.trial-answered', data.reply) };
  },
  render: ({ name, reply }) => ({
    title: 'Your trial lesson request was answered',
    body: [{ text: reply ? `“${name}” answered your request for a trial lesson: “${reply}”` : `“${name}” marked your request for a trial lesson as answered. They reach you with the contact you chose.` }],
    action: { label: 'See your requests', href: OWN_TRIAL_REQUESTS },
  }),
  sample: { schoolId: '0190a5c0-0000-7000-8000-0000000000d1', inquiryId: '0190a5c0-0000-7000-8000-0000000000d2', name: 'Demo Wing Chun Hall', reply: 'Come on Tuesday at 18:30.' },
};

/** "school.trial-declined" (M21): to the sender, when the school declines the request, with its reason if it gave one. */
const schoolTrialDeclined: NotificationTemplate<TrialNotice & { reason: string | null }> = {
  name: 'school.trial-declined',
  parse(payload) {
    const data = payloadObject('school.trial-declined', payload);
    return { ...trialNotice('school.trial-declined', payload), reason: trialText('school.trial-declined', data.reason) };
  },
  render: ({ name, reason }) => ({
    title: 'Your trial lesson request was declined',
    body: [{ text: reason ? `“${name}” cannot offer you a trial lesson now. Their reason: “${reason}”` : `“${name}” cannot offer you a trial lesson now. The school finder shows other schools.` }],
    action: { label: 'See your requests', href: OWN_TRIAL_REQUESTS },
  }),
  sample: { schoolId: '0190a5c0-0000-7000-8000-0000000000d1', inquiryId: '0190a5c0-0000-7000-8000-0000000000d2', name: 'Demo Wing Chun Hall', reason: null },
};

/** "school.instructor-invited" (journey review P3-10, ADR 0087): a school's owner asks a member to teach there. */
const schoolInstructorInvited: NotificationTemplate<{ schoolId: string; name: string }> = {
  name: 'school.instructor-invited',
  parse(payload) {
    const data = payloadObject('school.instructor-invited', payload);
    if (typeof data.name !== 'string' || data.name.trim() === '' || data.name.length > 200) throw new NotificationDataError('school.instructor-invited', 'name must be a short text');
    return { schoolId: uuidOf('school.instructor-invited', 'schoolId', payload), name: data.name.trim() };
  },
  render: ({ name }) => ({
    title: 'A school lists you as an instructor',
    body: [{ text: `“${name}” asks you to be listed as one of its instructors. You are shown on its page only once you accept.` }],
    action: { label: 'Accept or decline', href: '/dashboard/schools#instructor-invitations' },
  }),
  sample: { schoolId: '0190a5c0-0000-7000-8000-0000000000d1', name: 'Demo Wing Chun Hall' },
};

/** "naming.requested" (review 2026-11-13, ADR 0088): someone names you (or your organization) on their content; you accept or decline. */
const NAMING_TEXT: Record<string, (context: string) => { title: string; text: string }> = {
  organization_member: (c) => ({ title: 'An organization asks to list you as a member', text: `“${c}” asks to list you as one of its members. You are shown as a member only once you accept.` }),
  event_instructor: (c) => ({ title: 'An event names you as an instructor', text: `The event “${c}” names you as one of its instructors. You are shown on it only once you accept.` }),
  exam_examiner: (c) => ({ title: 'A passport names you as an examiner', text: `The training passport of ${c} names you as the examiner of an examination. Your name is shown on it only once you accept.` }),
  entry_issuer: (c) => ({ title: 'A passport names your organization', text: `A teacher names “${c}” as the issuer of an entry in a student's training passport. The organization is shown on it only once an administrator accepts.` }),
  organization_admin: (c) => ({ title: 'You are invited to help run an organization', text: `You are invited to be an administrator of “${c}”. You get its rights only once you accept.` }),
};
const namingRequested: NotificationTemplate<{ kind: string; context: string }> = {
  name: 'naming.requested',
  parse(payload) {
    const data = payloadObject('naming.requested', payload);
    if (typeof data.kind !== 'string' || !Object.hasOwn(NAMING_TEXT, data.kind)) throw new NotificationDataError('naming.requested', 'kind must be a naming kind');
    if (typeof data.context !== 'string' || data.context.trim() === '' || data.context.length > 200) throw new NotificationDataError('naming.requested', 'context must be a short text');
    return { kind: data.kind, context: data.context.trim() };
  },
  render: ({ kind, context }) => {
    const words = NAMING_TEXT[kind]!(context);
    return { title: words.title, body: [{ text: words.text }], action: { label: 'Accept or decline', href: '/dashboard/naming' } };
  },
  sample: { kind: 'organization_member', context: 'Demo Wing Chun Association' },
};

// --- Billing (M22; docs/adr/0025-billing.md) ------------------------------------------------------
// In test mode every text says so; a payment of live mode (payload `live`, ADR 0106) never does. The date and what happens, never a countdown (CLAUDE.md §11).

const PAID_PLANS = ['premium_student', 'pro_sifu', 'federation'] as const satisfies readonly PlanCode[];
const NO_CHARGE = 'This is test mode: no real charge is ever made.';
/** The sentence of test mode, with the space before it; nothing for a real payment. */
const testNote = (live?: true) => (live ? '' : ` ${NO_CHARGE}`);

interface BillingNotice {
  subscriptionId: string;
  planCode: (typeof PAID_PLANS)[number];
  /** M23: the organization of a Federation subscription; its billing page is the notice's action. */
  organizationId?: string;
  /** ADR 0106: a subscription of real payments. */
  live?: true;
}

function billingNotice(template: string, payload: unknown): BillingNotice & { data: Record<string, unknown> } {
  const data = payloadObject(template, payload);
  if (typeof data.planCode !== 'string' || !(PAID_PLANS as readonly string[]).includes(data.planCode)) throw new NotificationDataError(template, 'planCode must be a paid plan');
  const organizationId = data.organizationId === undefined ? undefined : uuidOf(template, 'organizationId', payload);
  return { subscriptionId: uuidOf(template, 'subscriptionId', payload), planCode: data.planCode as BillingNotice['planCode'], ...(organizationId ? { organizationId } : {}), ...(data.live === true ? { live: true as const } : {}), data };
}

/** M23: the billing page a billing notice opens: the account's, or the organization's. */
const billingAction = (organizationId?: string) =>
  organizationId ? ({ label: 'Open the organization’s billing', href: `/dashboard/organization/${organizationId}/billing` } as const) : SEE_YOUR_BILLING;

/** "billing.started" (M22): the subscription is active after a successful test checkout. */
const billingStarted: NotificationTemplate<BillingNotice & { renewsOn: string; cancelAtPeriodEnd: boolean }> = {
  name: 'billing.started',
  parse(payload) {
    const { data, ...base } = billingNotice('billing.started', payload);
    return { ...base, renewsOn: requiredDate('billing.started', 'renewsOn', data.renewsOn), cancelAtPeriodEnd: data.cancelAtPeriodEnd === true };
  },
  render: ({ planCode, organizationId, live, renewsOn, cancelAtPeriodEnd }) => ({
    title: `Your plan is now ${PLANS[planCode].name}`,
    body: [
      {
        text: `${PLANS[planCode].name} is active now. ${cancelAtPeriodEnd ? `It runs until ${formatDay(renewsOn)} and does not renew.` : `It renews on ${formatDay(renewsOn)}; you can cancel at any time.`}${testNote(live)}`,
      },
    ],
    action: billingAction(organizationId),
  }),
  sample: { subscriptionId: '0190a5c0-0000-7000-8000-0000000000e1', planCode: 'pro_sifu', renewsOn: '2027-01-15T10:00:00.000Z', cancelAtPeriodEnd: false },
};

/** "billing.cancel-scheduled" (M22): cancelled at the end of the period; access stays until then. */
const billingCancelScheduled: NotificationTemplate<BillingNotice & { endsOn: string }> = {
  name: 'billing.cancel-scheduled',
  parse(payload) {
    const { data, ...base } = billingNotice('billing.cancel-scheduled', payload);
    return { ...base, endsOn: requiredDate('billing.cancel-scheduled', 'endsOn', data.endsOn) };
  },
  render: ({ planCode, organizationId, live, endsOn }) => ({
    title: `${PLANS[planCode].name} will not renew`,
    body: [
      {
        text: `You cancelled ${PLANS[planCode].name}. You keep it until ${formatDay(endsOn)}, and it does not renew after that. Nothing you added is deleted. You can resume it before then.${testNote(live)}`,
      },
    ],
    action: billingAction(organizationId),
  }),
  sample: { subscriptionId: '0190a5c0-0000-7000-8000-0000000000e1', planCode: 'pro_sifu', endsOn: '2027-01-15T10:00:00.000Z' },
};

/** "billing.resumed" (M22): a cancellation at the period end was taken back. */
const billingResumed: NotificationTemplate<BillingNotice & { renewsOn: string }> = {
  name: 'billing.resumed',
  parse(payload) {
    const { data, ...base } = billingNotice('billing.resumed', payload);
    return { ...base, renewsOn: requiredDate('billing.resumed', 'renewsOn', data.renewsOn) };
  },
  render: ({ planCode, organizationId, live, renewsOn }) => ({
    title: `${PLANS[planCode].name} renews again`,
    body: [{ text: `You resumed ${PLANS[planCode].name}. It renews on ${formatDay(renewsOn)}.${testNote(live)}` }],
    action: billingAction(organizationId),
  }),
  sample: { subscriptionId: '0190a5c0-0000-7000-8000-0000000000e1', planCode: 'premium_student', renewsOn: '2027-01-15T10:00:00.000Z' },
};

/** "billing.payment-failed" (M22; DEFAULT M22, question 5): a renewal failed; access stays for the grace period. */
const billingPaymentFailed: NotificationTemplate<BillingNotice & { accessUntil: string }> = {
  name: 'billing.payment-failed',
  parse(payload) {
    const { data, ...base } = billingNotice('billing.payment-failed', payload);
    return { ...base, accessUntil: requiredDate('billing.payment-failed', 'accessUntil', data.accessUntil) };
  },
  render: ({ planCode, organizationId, live, accessUntil }) => ({
    title: `The renewal of ${PLANS[planCode].name} did not go through`,
    body: [
      {
        text: `The ${live ? 'payment' : 'test payment'} for the renewal of ${PLANS[planCode].name} failed. You keep the plan until ${formatDay(accessUntil)}. You can give another card on the billing page. If the payment does not go through by then, the plan ends; nothing you added is deleted.${testNote(live)}`,
      },
    ],
    action: billingAction(organizationId),
  }),
  sample: { subscriptionId: '0190a5c0-0000-7000-8000-0000000000e1', planCode: 'pro_sifu', accessUntil: '2027-01-22T10:00:00.000Z' },
};

/** "billing.payment-recovered" (M22): a failed renewal was paid within the grace period. */
const billingPaymentRecovered: NotificationTemplate<BillingNotice & { renewsOn: string }> = {
  name: 'billing.payment-recovered',
  parse(payload) {
    const { data, ...base } = billingNotice('billing.payment-recovered', payload);
    return { ...base, renewsOn: requiredDate('billing.payment-recovered', 'renewsOn', data.renewsOn) };
  },
  render: ({ planCode, organizationId, live, renewsOn }) => ({
    title: `${PLANS[planCode].name} is paid`,
    body: [{ text: `The renewal of ${PLANS[planCode].name} went through. It renews next on ${formatDay(renewsOn)}.${testNote(live)}` }],
    action: billingAction(organizationId),
  }),
  sample: { subscriptionId: '0190a5c0-0000-7000-8000-0000000000e1', planCode: 'pro_sifu', renewsOn: '2027-02-15T10:00:00.000Z' },
};

const BILLING_END_REASONS = ['unpaid', 'provider'] as const;

/** "billing.ended" (M22): a subscription ended for another reason than a cancellation at its period end. */
const billingEnded: NotificationTemplate<BillingNotice & { endedAt: string; reason: (typeof BILLING_END_REASONS)[number] }> = {
  name: 'billing.ended',
  parse(payload) {
    const { data, ...base } = billingNotice('billing.ended', payload);
    if (typeof data.reason !== 'string' || !(BILLING_END_REASONS as readonly string[]).includes(data.reason)) throw new NotificationDataError('billing.ended', 'reason must be unpaid or provider');
    return { ...base, endedAt: requiredDate('billing.ended', 'endedAt', data.endedAt), reason: data.reason as (typeof BILLING_END_REASONS)[number] };
  },
  render: ({ planCode, organizationId, live, endedAt, reason }) => ({
    title: `${PLANS[planCode].name} ended`,
    body: [
      {
        text: `${reason === 'unpaid' ? `The renewal of ${PLANS[planCode].name} was not paid in time, so the plan ended on ${formatDay(endedAt)}.` : `${PLANS[planCode].name} ended on ${formatDay(endedAt)}.`} ${whatStays(planCode, PLANS[planCode].audience === 'sifu' ? 'free_sifu' : PLANS[planCode].audience === 'student' ? 'free_student' : planCode)} You can choose the plan again on the plans page.${testNote(live)}`,
      },
    ],
    action: billingAction(organizationId),
  }),
  sample: { subscriptionId: '0190a5c0-0000-7000-8000-0000000000e1', planCode: 'pro_sifu', endedAt: '2027-01-22T10:00:00.000Z', reason: 'unpaid' },
};

const INTERVAL_BILLING = { month: 'monthly', year: 'yearly' } as const;
type Interval = keyof typeof INTERVAL_BILLING;
function intervalOf(template: string, value: unknown): Interval {
  if (value !== 'month' && value !== 'year') throw new NotificationDataError(template, 'interval must be month or year');
  return value;
}

/** "billing.plan-changed" (M23; DEFAULT M23, question 2): the plan or billing period changed now (an upgrade, or a scheduled change at its renewal). */
const billingPlanChanged: NotificationTemplate<BillingNotice & { interval: Interval; renewsOn: string }> = {
  name: 'billing.plan-changed',
  parse(payload) {
    const { data, ...base } = billingNotice('billing.plan-changed', payload);
    return { ...base, interval: intervalOf('billing.plan-changed', data.interval), renewsOn: requiredDate('billing.plan-changed', 'renewsOn', data.renewsOn) };
  },
  render: ({ planCode, organizationId, live, interval, renewsOn }) => ({
    // Said the same way for another plan (Premium Student to Professional Sifu, ADR 0111) and another period.
    title: `${organizationId ? 'Your organization’s' : 'Your'} plan is now ${PLANS[planCode].name}, billed ${INTERVAL_BILLING[interval]}`,
    body: [{ text: `The change is made. ${PLANS[planCode].name} renews on ${formatDay(renewsOn)}. The payment history shows what was charged.${testNote(live)}` }],
    action: billingAction(organizationId),
  }),
  sample: { subscriptionId: '0190a5c0-0000-7000-8000-0000000000e1', planCode: 'federation', organizationId: '0190a5c0-0000-7000-8000-00000000000c', interval: 'year', renewsOn: '2027-11-15T10:00:00.000Z' },
};

/** "billing.change-scheduled" (M23; DEFAULT M23, question 2): a downgrade starts at the end of the period. */
const billingChangeScheduled: NotificationTemplate<BillingNotice & { toPlanCode: (typeof PAID_PLANS)[number]; interval: Interval; startsOn: string }> = {
  name: 'billing.change-scheduled',
  parse(payload) {
    const { data, ...base } = billingNotice('billing.change-scheduled', payload);
    if (typeof data.toPlanCode !== 'string' || !(PAID_PLANS as readonly string[]).includes(data.toPlanCode)) throw new NotificationDataError('billing.change-scheduled', 'toPlanCode must be a paid plan');
    return {
      ...base,
      toPlanCode: data.toPlanCode as (typeof PAID_PLANS)[number],
      interval: intervalOf('billing.change-scheduled', data.interval),
      startsOn: requiredDate('billing.change-scheduled', 'startsOn', data.startsOn),
    };
  },
  render: ({ planCode, organizationId, live, toPlanCode, interval, startsOn }) => ({
    title: `A change to ${PLANS[toPlanCode].name}, billed ${INTERVAL_BILLING[interval]}, is scheduled`,
    body: [
      {
        text: `${PLANS[planCode].name} stays as it is until ${formatDay(startsOn)}. From then it renews as ${PLANS[toPlanCode].name}, billed ${INTERVAL_BILLING[interval]}. You can take the change back on the billing page before then.${testNote(live)}`,
      },
    ],
    action: billingAction(organizationId),
  }),
  sample: { subscriptionId: '0190a5c0-0000-7000-8000-0000000000e1', planCode: 'federation', organizationId: '0190a5c0-0000-7000-8000-00000000000c', toPlanCode: 'federation', interval: 'month', startsOn: '2027-11-15T10:00:00.000Z' },
};

/** An amount in cents and its currency, from a payload. */
function amountOf(template: string, data: Record<string, unknown>, key: 'amountCents' | 'refundedCents'): { cents: number; currency: string } {
  const cents = data[key];
  if (typeof cents !== 'number' || !Number.isInteger(cents) || cents <= 0) throw new NotificationDataError(template, `${key} must be a positive whole number`);
  if (typeof data.currency !== 'string' || !/^[a-z]{3}$/.test(data.currency)) throw new NotificationDataError(template, 'currency must be a currency code');
  return { cents, currency: data.currency };
}

/** "billing.payment-received" (ADR 0106): one payment, with its amount and the period it pays for. */
const billingPaymentReceived: NotificationTemplate<BillingNotice & { amountCents: number; currency: string; periodStart: string; periodEnd: string }> = {
  name: 'billing.payment-received',
  parse(payload) {
    const { data, ...base } = billingNotice('billing.payment-received', payload);
    const amount = amountOf('billing.payment-received', data, 'amountCents');
    return {
      ...base,
      amountCents: amount.cents,
      currency: amount.currency,
      periodStart: requiredDate('billing.payment-received', 'periodStart', data.periodStart),
      periodEnd: requiredDate('billing.payment-received', 'periodEnd', data.periodEnd),
    };
  },
  render: ({ planCode, organizationId, live, amountCents, currency, periodStart, periodEnd }) => ({
    title: `Payment received: ${formatAmount(amountCents, currency)} for ${PLANS[planCode].name}`,
    body: [{ text: `We received ${formatAmount(amountCents, currency)} for ${PLANS[planCode].name}, ${formatDay(periodStart)} to ${formatDay(periodEnd)}. Your payments are listed on the billing page.${testNote(live)}` }],
    action: billingAction(organizationId),
  }),
  sample: { subscriptionId: '0190a5c0-0000-7000-8000-0000000000e1', planCode: 'pro_sifu', amountCents: 1900, currency: 'usd', periodStart: '2026-12-15T10:00:00.000Z', periodEnd: '2027-01-15T10:00:00.000Z' },
};

/** "billing.refunded" (ADR 0106): money of one payment was given back; the plan itself is not changed by it. */
const billingRefunded: NotificationTemplate<BillingNotice & { refundedCents: number; currency: string; issuedAt: string }> = {
  name: 'billing.refunded',
  parse(payload) {
    const { data, ...base } = billingNotice('billing.refunded', payload);
    const amount = amountOf('billing.refunded', data, 'refundedCents');
    return { ...base, refundedCents: amount.cents, currency: amount.currency, issuedAt: requiredDate('billing.refunded', 'issuedAt', data.issuedAt) };
  },
  render: ({ planCode, organizationId, live, refundedCents, currency, issuedAt }) => ({
    title: `Refund: ${formatAmount(refundedCents, currency)} for ${PLANS[planCode].name}`,
    body: [
      {
        text: `${formatAmount(refundedCents, currency)} of your payment of ${formatDay(issuedAt)} for ${PLANS[planCode].name} was refunded to the card you paid with. It can take a few days to show on your statement.${testNote(live)}`,
      },
    ],
    action: billingAction(organizationId),
  }),
  sample: { subscriptionId: '0190a5c0-0000-7000-8000-0000000000e1', planCode: 'pro_sifu', refundedCents: 1900, currency: 'usd', issuedAt: '2026-12-15T10:00:00.000Z' },
};

// --- Federation trials (M23; specification §10.2; docs/adr/0026-federation-billing.md) -------------
// To every admin of the organization, in the Plan category (e-mail on by default, may be switched
// off). The date, never a countdown, and that nothing is charged or deleted (CLAUDE.md §11).

interface TrialNoticeData {
  organizationId: string;
  trialId: string;
  endsAt: string;
}

function federationTrialNotice(template: string, payload: unknown): TrialNoticeData & { data: Record<string, unknown> } {
  const data = payloadObject(template, payload);
  return { organizationId: uuidOf(template, 'organizationId', payload), trialId: uuidOf(template, 'trialId', payload), endsAt: requiredDate(template, 'endsAt', data.endsAt), data };
}

const ORGANIZATION_BILLING = (organizationId: string) => ({ label: 'Open the organization’s billing', href: `/dashboard/organization/${organizationId}/billing` }) as const;
const TRIAL_KEEPS = 'Nothing is charged without a subscription, and the members, school links and history of the organization are kept.';

/** "federation.trial-started" (M23): an administrator started a Federation trial for the organization. */
const federationTrialStarted: NotificationTemplate<TrialNoticeData> = {
  name: 'federation.trial-started',
  parse(payload) {
    const { organizationId, trialId, endsAt } = federationTrialNotice('federation.trial-started', payload);
    return { organizationId, trialId, endsAt };
  },
  render: ({ organizationId, endsAt }) => ({
    title: 'Your organization has a Federation trial',
    body: [
      {
        text: `Your organization can use Federation until ${formatDay(endsAt)}, with no card. Before then you can choose monthly or yearly billing to continue; the first payment would be due when the trial ends. ${TRIAL_KEEPS}`,
      },
    ],
    action: ORGANIZATION_BILLING(organizationId),
  }),
  sample: { organizationId: '0190a5c0-0000-7000-8000-00000000000c', trialId: '0190a5c0-0000-7000-8000-0000000000e7', endsAt: '2027-11-11T10:00:00.000Z' },
};

/** "federation.trial-ending" (M23; specification §10.2): 14 and 7 days before the trial ends. */
const federationTrialEnding: NotificationTemplate<TrialNoticeData & { daysBefore: 14 | 7; live?: true }> = {
  name: 'federation.trial-ending',
  parse(payload) {
    const { data, ...base } = federationTrialNotice('federation.trial-ending', payload);
    if (data.daysBefore !== 14 && data.daysBefore !== 7) throw new NotificationDataError('federation.trial-ending', 'daysBefore must be 14 or 7');
    return { ...base, daysBefore: data.daysBefore, ...(data.live === true ? { live: true as const } : {}) };
  },
  render: ({ organizationId, endsAt, live }) => ({
    title: `Your organization’s Federation trial ends on ${formatDay(endsAt)}`,
    body: [
      {
        text: `The Federation trial of your organization ends on ${formatDay(endsAt)}. To continue, an owner can choose monthly or yearly billing on the billing page; the first payment would be due on that date. If you do nothing, the trial simply ends. ${TRIAL_KEEPS}${testNote(live)}`,
      },
    ],
    action: ORGANIZATION_BILLING(organizationId),
  }),
  sample: { organizationId: '0190a5c0-0000-7000-8000-00000000000c', trialId: '0190a5c0-0000-7000-8000-0000000000e7', endsAt: '2027-11-11T10:00:00.000Z', daysBefore: 14 },
};

/** "federation.trial-ended" (M23): the trial ran out without a subscription, or an administrator ended it. */
const federationTrialEnded: NotificationTemplate<TrialNoticeData & { reason: 'expired' | 'revoked' }> = {
  name: 'federation.trial-ended',
  parse(payload) {
    const { data, ...base } = federationTrialNotice('federation.trial-ended', payload);
    if (data.reason !== 'expired' && data.reason !== 'revoked') throw new NotificationDataError('federation.trial-ended', 'reason must be expired or revoked');
    return { ...base, reason: data.reason };
  },
  render: ({ organizationId, endsAt, reason }) => ({
    title: 'Your organization’s Federation trial has ended',
    body: [
      {
        text: `${reason === 'expired' ? `The Federation trial of your organization ended on ${formatDay(endsAt)}.` : `An administrator ended the Federation trial of your organization on ${formatDay(endsAt)}.`} No card was taken and nothing was charged. The members, school links, events and history stay; managing members and schools needs Federation again. An owner can choose monthly or yearly billing on the billing page.`,
      },
    ],
    action: ORGANIZATION_BILLING(organizationId),
  }),
  sample: { organizationId: '0190a5c0-0000-7000-8000-00000000000c', trialId: '0190a5c0-0000-7000-8000-0000000000e7', endsAt: '2027-11-11T10:00:00.000Z', reason: 'expired' },
};

// --- Governance (M25; docs/adr/0028-governance.md) ------------------------------------------------
// Neutral words: a decision has reasons, an unsuccessful report counts against no one, and
// inactivity is never treated as a death. No names, only ids and states (the pages show the rest).

const SUCCESSION_PAGE = '/dashboard/succession';

function idOf(template: string, payload: unknown, key: string): string {
  const value = payloadObject(template, payload)[key];
  if (typeof value !== 'string' || !UUID.test(value)) throw new NotificationDataError(template, `${key} must be a UUID`);
  return value;
}

function oneOf<T extends string>(template: string, payload: unknown, key: string, values: readonly T[]): T {
  const value = payloadObject(template, payload)[key];
  if (typeof value !== 'string' || !(values as readonly string[]).includes(value)) throw new NotificationDataError(template, `${key} must be one of ${values.join(', ')}`);
  return value as T;
}

/** "succession.nominated" (M25): to the student an owner nominated as their digital successor. */
const successionNominated: NotificationTemplate<{ nominationId: string }> = {
  name: 'succession.nominated',
  parse: (payload) => ({ nominationId: idOf('succession.nominated', payload, 'nominationId') }),
  render: () => ({
    title: 'You were nominated as a digital successor',
    body: [{ text: 'One of your teachers asked you to be their digital successor: if they die or stop using WingChunRoots, you may ask the administrators to pass their school or organization administration to you. You can accept or decline. Accepting changes nothing now.' }],
    action: { label: 'See the nomination', href: SUCCESSION_PAGE },
  }),
  sample: { nominationId: '0190a5c0-0000-7000-8000-0000000000e1' },
};

/** "succession.answered" (M25): to the owner, when the nominee accepts or declines. */
const successionAnswered: NotificationTemplate<{ nominationId: string; answer: 'accepted' | 'declined' }> = {
  name: 'succession.answered',
  parse: (payload) => ({ nominationId: idOf('succession.answered', payload, 'nominationId'), answer: oneOf('succession.answered', payload, 'answer', ['accepted', 'declined'] as const) }),
  render: ({ answer }) => ({
    title: answer === 'accepted' ? 'Your successor accepted' : 'Your nominee declined',
    body: [{ text: answer === 'accepted' ? 'The student you nominated accepted to be your digital successor. You can revoke the nomination at any time.' : 'The student you nominated declined to be your digital successor. You can nominate another of your verified students.' }],
    action: { label: 'Open Succession', href: SUCCESSION_PAGE },
  }),
  sample: { nominationId: '0190a5c0-0000-7000-8000-0000000000e1', answer: 'accepted' },
};

/** "succession.revoked" (M25): to the nominee, when the owner revokes the nomination. */
const successionRevoked: NotificationTemplate<{ nominationId: string }> = {
  name: 'succession.revoked',
  parse: (payload) => ({ nominationId: idOf('succession.revoked', payload, 'nominationId') }),
  render: () => ({
    title: 'A nomination as successor was revoked',
    body: [{ text: 'Your teacher revoked your nomination as their digital successor. Your training record and your relationship with them do not change.' }],
    action: { label: 'Open Succession', href: SUCCESSION_PAGE },
  }),
  sample: { nominationId: '0190a5c0-0000-7000-8000-0000000000e1' },
};

/** "succession.requested" (M25): to the owner, when their accepted successor sends a succession request. */
const successionRequested: NotificationTemplate<{ requestId: string; basis: 'reported_death' | 'inactivity' }> = {
  name: 'succession.requested',
  parse: (payload) => ({ requestId: idOf('succession.requested', payload, 'requestId'), basis: oneOf('succession.requested', payload, 'basis', ['reported_death', 'inactivity'] as const) }),
  render: () => ({
    title: 'A succession request about your administration',
    body: [{ text: 'Your digital successor asked the administrators to pass your school or organization administration to them. Nothing changes unless an administrator approves it after checking the evidence. If you still use your account, say so in Succession: you can revoke the nomination, which closes the request.' }],
    action: { label: 'Open Succession', href: SUCCESSION_PAGE },
  }),
  sample: { requestId: '0190a5c0-0000-7000-8000-0000000000e2', basis: 'inactivity' },
};

/** "succession.decided" (M25): to the successor and the owner, when an administrator decides a succession request. */
const successionDecided: NotificationTemplate<{ caseId: string; decision: 'approved' | 'rejected'; role: 'successor' | 'owner' }> = {
  name: 'succession.decided',
  parse: (payload) => ({
    caseId: caseIdOf('succession.decided', payload),
    decision: oneOf('succession.decided', payload, 'decision', ['approved', 'rejected'] as const),
    role: oneOf('succession.decided', payload, 'role', ['successor', 'owner'] as const),
  }),
  render: ({ caseId, decision, role }) => ({
    title: decision === 'approved' ? 'Succession approved' : 'Succession request not approved',
    body: [
      {
        text:
          decision === 'approved'
            ? role === 'successor'
              ? 'An administrator approved your succession request: the school and organization administration of your teacher is yours now. Their historical record, students and relationships stay as they are.'
              : 'An administrator approved the succession request of your successor: your school and organization administration passed to them. Your historical record and your relationships stay as they are; an administrator can help if this is wrong.'
            : role === 'successor'
              ? 'An administrator did not approve your succession request. Their reason is on the case page.'
              : 'An administrator did not approve the succession request about your administration. Nothing changed.',
      },
    ],
    action: role === 'successor' ? { label: 'Open the case', href: `/dashboard/cases/${caseId}` } : { label: 'Open Succession', href: SUCCESSION_PAGE },
  }),
  sample: { caseId: '0190a5c0-0000-7000-8000-0000000000e3', decision: 'approved', role: 'successor' },
};

/** "dispute.decided" (M25): to the member who sent a lineage dispute report, when a moderator decides it. */
const disputeDecided: NotificationTemplate<{ caseId: string; outcome: 'upheld' | 'not_upheld' }> = {
  name: 'dispute.decided',
  parse: (payload) => ({ caseId: caseIdOf('dispute.decided', payload), outcome: oneOf('dispute.decided', payload, 'outcome', ['upheld', 'not_upheld'] as const) }),
  render: ({ caseId, outcome }) => ({
    title: outcome === 'upheld' ? 'Your report opened an arbitration' : 'Your report was reviewed',
    body: [
      {
        text:
          outcome === 'upheld'
            ? 'A moderator found that your evidence needs a formal review: the relationship is now in arbitration, and both people are asked for evidence.'
            : 'A moderator reviewed your report and the relationship stays as it is. Their reason is on the case page. A report that is not upheld does not count against you. You can appeal once.',
      },
    ],
    action: { label: 'Open the case', href: `/dashboard/cases/${caseId}` },
  }),
  sample: { caseId: '0190a5c0-0000-7000-8000-0000000000e4', outcome: 'not_upheld' },
};

/** "appeal.decided" (M25): to the party who appealed, when another member of staff decides the appeal. */
const appealDecided: NotificationTemplate<{ caseId: string; outcome: 'upheld' | 'rejected' }> = {
  name: 'appeal.decided',
  parse: (payload) => ({ caseId: caseIdOf('appeal.decided', payload), outcome: oneOf('appeal.decided', payload, 'outcome', ['upheld', 'rejected'] as const) }),
  render: ({ caseId, outcome }) => ({
    title: outcome === 'upheld' ? 'Your appeal was upheld' : 'Your appeal was not upheld',
    body: [
      {
        text:
          outcome === 'upheld'
            ? 'Another member of staff reviewed your appeal and reopened the decision: it is decided again, by someone other than who decided it first.'
            : 'Another member of staff reviewed your appeal and the decision stands. Their reason is on the case page.',
      },
    ],
    action: { label: 'Open the case', href: `/dashboard/cases/${caseId}` },
  }),
  sample: { caseId: '0190a5c0-0000-7000-8000-0000000000e5', outcome: 'rejected' },
};

/** "proposal.decided" (M25): to the member who proposed a change to an archival record. */
const proposalDecided: NotificationTemplate<{ caseId: string; decision: 'approved' | 'rejected' }> = {
  name: 'proposal.decided',
  parse: (payload) => ({ caseId: caseIdOf('proposal.decided', payload), decision: oneOf('proposal.decided', payload, 'decision', ['approved', 'rejected'] as const) }),
  render: ({ caseId, decision }) => ({
    title: decision === 'approved' ? 'Your proposed change was applied' : 'Your proposed change was not applied',
    body: [{ text: decision === 'approved' ? 'An archivist approved your change to the archival record. It is in the record’s change history.' : 'An archivist did not apply your change to the archival record. Their reason is on the case page.' }],
    action: { label: 'Open the case', href: `/dashboard/cases/${caseId}` },
  }),
  sample: { caseId: '0190a5c0-0000-7000-8000-0000000000e6', decision: 'approved' },
};

/**
 * "case.question" (M25): to the member who opened a governance case (a succession request, a
 * lineage report, an appeal or a proposed record change) when a member of staff asks them for more.
 * No question in the notice: it is on the case page.
 */
const caseQuestion: NotificationTemplate<{ caseId: string }> = {
  name: 'case.question',
  parse: (payload) => ({ caseId: caseIdOf('case.question', payload) }),
  render: ({ caseId }) => ({
    title: 'A question about your case',
    body: [{ text: 'A member of staff asked you for more information about your case. Their question is on the case page; you can answer there.' }],
    action: { label: 'Open the case', href: `/dashboard/cases/${caseId}` },
  }),
  sample: { caseId: '0190a5c0-0000-7000-8000-0000000000e7' },
};

/**
 * "claim.confirmation_asked" (role replay 2026-11-25, P3-8, ADR 0067): to a verified teacher of a
 * record that someone asked to claim, when a reviewer asks whether it is their student. No name in
 * the payload: the answer page shows the student to the teacher alone.
 */
const claimConfirmationAsked: NotificationTemplate<{ confirmationId: string }> = {
  name: 'claim.confirmation_asked',
  parse: (payload) => ({ confirmationId: uuidOf('claim.confirmation_asked', 'confirmationId', payload) }),
  render: ({ confirmationId }) => ({
    title: 'The reviewers ask you about a student',
    body: [{ text: 'Someone asked to take over the profile of one of your students. The reviewers ask whether you know it is your student. Your answer helps them decide; only they read it.' }],
    action: { label: 'Answer', href: `/dashboard/confirmations/${confirmationId}` },
  }),
  sample: { confirmationId: '0190a5c0-0000-7000-8000-0000000000f1' },
};

// --- Impersonation reports (ADR 0089) ------------------------------------------------------------

type IdentityStage = 'held' | 'closed' | 'upheld' | 'dismissed' | 'unsettled' | 'hold_lifted';
type IdentitySide = 'reporter' | 'reported';
const IDENTITY_STAGES: readonly IdentityStage[] = ['held', 'closed', 'upheld', 'dismissed', 'unsettled', 'hold_lifted'];

const IDENTITY_TEXT: Record<IdentitySide, Partial<Record<IdentityStage, { title: string; body: string }>>> = {
  reporter: {
    held: {
      title: 'Your report was checked',
      body: 'A moderator checked your report and put the profile on hold: it cannot be renamed, hidden, deleted or handed over while the administrators decide. Add your proof on the case page within 14 days.',
    },
    closed: { title: 'Your report was closed', body: 'A moderator closed your report without putting the profile on hold. The reason is on the case page.' },
    upheld: { title: 'Your report was upheld', body: 'The administrators upheld your report. What changed is on the case page.' },
    dismissed: { title: 'Your report was not upheld', body: 'The administrators did not uphold your report. The reason is on the case page.' },
    unsettled: {
      title: 'Your report could not be settled',
      body: 'The administrators could not settle whose profile it is from the proof sent, and the hold is lifted. The reason is on the case page. You can report again in 30 days with new proof.',
    },
  },
  reported: {
    held: {
      title: 'Someone says your profile is theirs',
      body: 'Another member says that the profile on your account is theirs. While the administrators check, it cannot be renamed, hidden, deleted or handed over, and requests to it wait. You can show that it is yours on the case page within 14 days.',
    },
    upheld: { title: 'A decision about your profile', body: 'The administrators decided that the profile on your account belongs to someone else. The reason is on the case page.' },
    dismissed: { title: 'The report about your profile was not upheld', body: 'The administrators did not uphold the report about your profile, and the hold is lifted.' },
    unsettled: { title: 'The report about your profile is closed', body: 'The administrators closed the report about your profile without a change, and the hold is lifted.' },
    hold_lifted: { title: 'The hold on your profile ended', body: 'The hold on your profile ended. You can change it again; the report still waits for a decision.' },
  },
};

/**
 * "identity.notice" (ADR 0089): to the reporter and, once a moderator put the profile on hold, to the
 * account that holds it, at each stage of an impersonation report. No name and nothing of the other
 * side: the case page shows each side its own part.
 */
const identityNotice: NotificationTemplate<{ caseId: string; stage: IdentityStage; side: IdentitySide }> = {
  name: 'identity.notice',
  parse(payload) {
    const caseId = caseIdOf('identity.notice', payload);
    const data = payloadObject('identity.notice', payload);
    const side = data.side === 'reported' ? 'reported' : data.side === 'reporter' ? 'reporter' : null;
    const stage = IDENTITY_STAGES.includes(data.stage as IdentityStage) ? (data.stage as IdentityStage) : null;
    if (!side || !stage || !IDENTITY_TEXT[side][stage]) throw new NotificationDataError('identity.notice', 'stage and side must be a stage of that side');
    return { caseId, stage, side };
  },
  render: ({ caseId, stage, side }) => ({
    title: IDENTITY_TEXT[side][stage]!.title,
    body: [{ text: IDENTITY_TEXT[side][stage]!.body }],
    action: { label: 'Open the case', href: `/dashboard/cases/${caseId}` },
  }),
  sample: { caseId: '0190a5c0-0000-7000-8000-0000000000f2', stage: 'held', side: 'reporter' },
};

/**
 * "identity.vouch_asked" (ADR 0089, decision 6): to a verified teacher or a verified member asked to
 * vouch for one side of an impersonation report. No name: the answer page shows the profile and the
 * message of the side that asked.
 */
const identityVouchAsked: NotificationTemplate<{ vouchId: string }> = {
  name: 'identity.vouch_asked',
  parse: (payload) => ({ vouchId: uuidOf('identity.vouch_asked', 'vouchId', payload) }),
  render: ({ vouchId }) => ({
    title: 'Someone asks you to vouch for them',
    body: [{ text: 'A member asks you to confirm who they are, for the WingChunRoots administrators. Answer only if you know. Only the administrators read your answer.' }],
    action: { label: 'Answer', href: `/dashboard/vouches/${vouchId}` },
  }),
  sample: { vouchId: '0190a5c0-0000-7000-8000-0000000000f3' },
};

/** Every notification template, by name (= template.name). */
export const NOTIFICATION_TEMPLATES = {
  'mail-check.sent': mailCheckSent,
  'account.deletion-requested': accountDeletionRequested,
  'place.missing': placeMissing,
  'lineage.missing': lineageMissing,
  'pilot-access.requested': pilotAccessRequested,
  'pilot-access.closed': pilotAccessClosed,
  'plan.granted': planGranted,
  'plan.revoked': planRevoked,
  'relationship.requested': relationshipRequested,
  'relationship.approved': relationshipApproved,
  'relationship.rejected': relationshipRejected,
  'relationship.ended': relationshipEnded,
  'relationship.reminder': relationshipReminder,
  'review.decided': reviewDecided,
  'review.opened': reviewOpened,
  'review.updated': reviewUpdated,
  'school.submitted': schoolSubmitted,
  'school.reviewed': schoolReviewed,
  'claim.decided': claimDecided,
  'invitation.claimed': invitationClaimed,
  'instructor.decided': instructorDecided,
  'relationship.arbitration': relationshipArbitration,
  // M15.
  'organization.reviewed': organizationReviewed,
  'organization.admin_added': organizationAdminAdded,
  'organization.school_requested': organizationSchoolRequested,
  'organization.school_answered': organizationSchoolAnswered,
  // M24.
  'organization.member_left': organizationMemberLeft,
  'organization.membership_ended': organizationMembershipEnded,
  // M17.
  'event.published': eventPublished,
  'event.cancelled': eventCancelled,
  // M18.
  'security.password-changed': securityPasswordChanged,
  'security.two-factor-enabled': securityTwoFactorEnabled,
  'security.two-factor-disabled': securityTwoFactorDisabled,
  'security.backup-codes': securityBackupCodes,
  'security.email-changed': securityEmailChanged,
  'plan.expiring': planExpiring,
  'plan.expired': planExpired,
  'limit.reached': limitReached,
  'content.removed': contentRemoved,
  // Review 2026-11.
  'profile.taken-down': profileTakenDown,
  'profile.restored': profileRestored,
  // M19.
  'passport.entry-added': passportEntryAdded,
  'passport.correction': passportCorrection,
  // ADR 0046.
  'passport.attendance-claimed': passportAttendanceClaimed,
  'passport.attendance-decided': passportAttendanceDecided,
  // M20.
  'school.activity-awaiting': schoolActivityAwaiting,
  'school.activity-hidden': schoolActivityHidden,
  // M21.
  'school.trial-requested': schoolTrialRequested,
  'school.trial-answered': schoolTrialAnswered,
  'school.trial-declined': schoolTrialDeclined,
  'school.instructor-invited': schoolInstructorInvited,
  'naming.requested': namingRequested,
  // M22.
  'billing.started': billingStarted,
  'billing.cancel-scheduled': billingCancelScheduled,
  'billing.resumed': billingResumed,
  'billing.payment-failed': billingPaymentFailed,
  'billing.payment-recovered': billingPaymentRecovered,
  'billing.ended': billingEnded,
  // M23.
  'billing.plan-changed': billingPlanChanged,
  'billing.change-scheduled': billingChangeScheduled,
  'billing.payment-received': billingPaymentReceived,
  'billing.refunded': billingRefunded,
  'federation.trial-started': federationTrialStarted,
  'federation.trial-ending': federationTrialEnding,
  'federation.trial-ended': federationTrialEnded,
  // M25.
  'succession.nominated': successionNominated,
  'succession.answered': successionAnswered,
  'succession.revoked': successionRevoked,
  'succession.requested': successionRequested,
  'succession.decided': successionDecided,
  'dispute.decided': disputeDecided,
  'appeal.decided': appealDecided,
  'proposal.decided': proposalDecided,
  'case.question': caseQuestion,
  // ADR 0067.
  'claim.confirmation_asked': claimConfirmationAsked,
  // ADR 0089.
  'identity.notice': identityNotice,
  'identity.vouch_asked': identityVouchAsked,
  // ADR 0048.
  'family.digest': familyDigest,
} as const;

export type NotificationTemplateName = keyof typeof NOTIFICATION_TEMPLATES;

export function isNotificationTemplateName(name: string): name is NotificationTemplateName {
  return Object.hasOwn(NOTIFICATION_TEMPLATES, name);
}

/** Renders a stored notification. Throws NotificationDataError for an unknown template or bad payload. */
export function renderNotification(template: string, payload: unknown, context: NotificationContext = {}): RenderedNotification {
  if (!isNotificationTemplateName(template)) throw new NotificationDataError(template, 'unknown template');
  const definition = NOTIFICATION_TEMPLATES[template] as NotificationTemplate<unknown>;
  return definition.render(definition.parse(payload), context);
}
