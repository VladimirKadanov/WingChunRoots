// The notification catalog (milestone M18, In scope 1; docs/adr/0021-notices.md): one entry for
// every kind of notice the app sends, with its category, its channels and whether its e-mail is on
// by default. src/server/services/notify.ts reads it for every notice; templates.test.ts checks that
// no kind is outside it and no kind lacks a text.
//
// Channels:
// - dashboard: always (DEFAULT M18, question 1): every notice is in /dashboard/notifications.
// - email: null (dashboard only), 'notice' (the generic e-mail, src/server/templates/email/notice.tsx,
//   which renders the notice's own text from notifications.ts), or a dedicated e-mail template of
//   M09–M10b, which the sender fills with its own data.
//
// Whether an e-mail goes out (notify.ts): the kind has an e-mail channel, and its category cannot be
// switched off (security, account, billing) or the account's choice for the category says yes; without a
// choice, the kind's `emailDefault`.

import { NOTIFICATION_CATEGORIES } from '../db/schema/common';
import type { EmailTemplateName } from './email';
import type { NotificationTemplateName } from './notifications';

export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];
export { NOTIFICATION_CATEGORIES };

export interface CategoryDefinition {
  /** The heading of the category in /account/notifications and on the unsubscribe page. */
  label: string;
  /** What the category's notices are about, one sentence. */
  description: string;
  /** False for security and the legal notices of the account: their e-mail is never switched off. */
  optOut: boolean;
  /** The e-mail of the category without a choice of the account (DEFAULT M18, question 1). */
  emailDefault: boolean;
}

/**
 * DEFAULT M18 (question 1): e-mail is on by default for security, account, plan, teaching, review,
 * schools and organizations, and off for events (as in M17); security and account cannot be
 * switched off.
 */
export const CATEGORIES: Readonly<Record<NotificationCategory, CategoryDefinition>> = {
  security: {
    label: 'Security',
    description: 'Your password, two-factor authentication, backup codes and e-mail address.',
    optOut: false,
    emailDefault: true,
  },
  account: {
    label: 'Account',
    description: 'Deletion of your account, changes to the terms, and content the moderators removed, with their reason.',
    optOut: false,
    emailDefault: true,
  },
  plan: { label: 'Plan', description: 'Your plan, its end date, and the limits of your plan.', optOut: true, emailDefault: true },
  teaching: {
    label: 'Teachers and students',
    description: 'Requests, approvals, invitations, ended training and training passport entries between you and your teachers or students.',
    optOut: true,
    emailDefault: true,
  },
  review: {
    label: 'Reviews',
    description: 'Decisions of the reviewers about your claims, your instructor verification and arbitration.',
    optOut: true,
    emailDefault: true,
  },
  schools: {
    label: 'Schools',
    description: 'The review of the schools you listed, the requests to confirm that a listing is current, and trial lesson requests and their answers.',
    optOut: true,
    emailDefault: true,
  },
  organizations: { label: 'Organizations', description: 'The review of your organization and its schools.', optOut: true, emailDefault: true },
  events: {
    label: 'Events',
    description: 'Events your teachers publish or cancel (Premium Student).',
    optOut: true,
    emailDefault: false,
  },
  // M22 (DEFAULT M22, question 6): the notices of a paid subscription in test mode; never switched off.
  billing: {
    label: 'Billing',
    description: 'Your subscription: its start, payments, cancellation, renewal, a failed payment, a refund and its end.',
    optOut: false,
    emailDefault: true,
  },
  // ADR 0048: the weekly digest of the kung fu family (Premium Student, Professional Sifu); e-mail on
  // by default, which the account may switch off. DEFAULT ADR 0048: on, since the account chose to follow.
  family: {
    label: 'Kung fu family',
    description: 'The weekly digest of who joined under your teachers and the new ranks of the people you follow (Premium Student).',
    optOut: true,
    emailDefault: true,
  },
};

export type EmailChannel = null | 'notice' | EmailTemplateName;

export interface CatalogEntry {
  category: NotificationCategory;
  /** The e-mail of the kind, or null for the dashboard only. */
  email: EmailChannel;
  /** Whether the e-mail goes out when the account has made no choice for the category. */
  emailDefault: boolean;
}

const dashboardOnly = (category: NotificationCategory): CatalogEntry => ({ category, email: null, emailDefault: false });
const mailed = (category: NotificationCategory, email: Exclude<EmailChannel, null>): CatalogEntry => ({
  category,
  email,
  emailDefault: CATEGORIES[category].emailDefault,
});

/**
 * Every kind of notice. The kinds of M02–M17 keep their channels: a dedicated e-mail stays the one
 * it was, a dashboard-only notice stays dashboard-only, except the four that M18 adds an e-mail to
 * (In scope 5): relationship.ended, invitation.claimed, school.reviewed and organization.reviewed
 * (DEFAULT M18, question 4: every stage and decision, not only the accepting ones).
 */
export const NOTIFICATION_CATALOG = {
  // M01b, M07, M08: system and staff notices, and the plan notices of an admin's grant.
  'mail-check.sent': dashboardOnly('account'),
  'account.deletion-requested': dashboardOnly('account'),
  // Role replay 2026-11-25, P2-12: "My city is missing", to every admin.
  'place.missing': dashboardOnly('account'),
  // Journey review 2026-11-26, P2-2: "My lineage is not listed", to every archivist and admin.
  'lineage.missing': dashboardOnly('account'),
  'pilot-access.requested': dashboardOnly('plan'),
  'pilot-access.closed': dashboardOnly('plan'),
  'plan.granted': dashboardOnly('plan'),
  'plan.revoked': dashboardOnly('plan'),
  // M09: teacher requests (their e-mails since M09).
  'relationship.requested': mailed('teaching', 'relationship-requested'),
  'relationship.approved': mailed('teaching', 'relationship-approved'),
  'relationship.rejected': mailed('teaching', 'relationship-rejected'),
  'relationship.ended': mailed('teaching', 'notice'),
  // Role replay 2026-11-25 (P2-1, ADR 0060): a student's reminder, at most once every 14 days.
  'relationship.reminder': mailed('teaching', 'notice'),
  // M10a, M10b: reviews (staff notices stay in the dashboard).
  'review.decided': mailed('review', 'review-decided'),
  'review.opened': dashboardOnly('review'),
  'review.updated': dashboardOnly('review'),
  'claim.decided': mailed('review', 'claim-decided'),
  // Role replay 2026-11-25 (P3-8, ADR 0067): a reviewer asks a teacher about a claim.
  'claim.confirmation_asked': mailed('review', 'notice'),
  // ADR 0089: impersonation reports. Account notices: never switched off (they are about the profile).
  'identity.notice': mailed('account', 'notice'),
  'identity.vouch_asked': mailed('review', 'notice'),
  'invitation.claimed': mailed('teaching', 'notice'),
  'instructor.decided': mailed('review', 'instructor-decided'),
  // DEFAULT D19: both parties of an arbitration, its decision included (e-mailed since M10b).
  'relationship.arbitration': mailed('review', 'relationship-arbitration'),
  // M11: school listings.
  'school.submitted': dashboardOnly('schools'),
  'school.reviewed': mailed('schools', 'notice'),
  // M15: organizations.
  'organization.reviewed': mailed('organizations', 'notice'),
  'organization.admin_added': dashboardOnly('organizations'),
  'organization.school_requested': dashboardOnly('organizations'),
  'organization.school_answered': dashboardOnly('organizations'),
  // M24: separations (DEFAULT M24 question 10: in the dashboard, no e-mail).
  'organization.member_left': dashboardOnly('organizations'),
  'organization.membership_ended': dashboardOnly('organizations'),
  // M17: events (DEFAULT M17, question 3: e-mail off by default; an account may switch it on).
  'event.published': mailed('events', 'notice'),
  'event.cancelled': mailed('events', 'notice'),
  // M18: security (e-mail always), the end of a plan, a limit (dashboard only; DEFAULT M18,
  // question 2), and content removed by the moderators (a statement of reasons: never off).
  'security.password-changed': mailed('security', 'notice'),
  'security.two-factor-enabled': mailed('security', 'notice'),
  'security.two-factor-disabled': mailed('security', 'notice'),
  'security.backup-codes': mailed('security', 'notice'),
  'security.email-changed': mailed('security', 'notice'),
  'plan.expiring': mailed('plan', 'notice'),
  'plan.expired': mailed('plan', 'notice'),
  'limit.reached': dashboardOnly('plan'),
  'content.removed': mailed('account', 'notice'),
  // Review 2026-11 (docs/adr/0030-takedown-suspension-erasure.md): a staff take-down of a profile and
  // its restore: a statement of reasons to the owner, never off.
  'profile.taken-down': mailed('account', 'notice'),
  'profile.restored': mailed('account', 'notice'),
  // M19: the training passport, between teachers and students (docs/adr/0022-passport.md).
  'passport.entry-added': mailed('teaching', 'notice'),
  'passport.correction': mailed('teaching', 'notice'),
  // ADR 0046: a student's claim of attendance, to the organizer; the decision, to the student.
  'passport.attendance-claimed': mailed('teaching', 'notice'),
  'passport.attendance-decided': mailed('teaching', 'notice'),
  // M20: the activity check of a listed school (docs/adr/0023-school-activity.md; DEFAULT D17):
  // e-mailed by default in the Schools category, which the account may switch off.
  'school.activity-awaiting': mailed('schools', 'notice'),
  'school.activity-hidden': mailed('schools', 'notice'),
  // M21: trial lesson requests (docs/adr/0024-trial-lessons.md; DEFAULT M21, question 4): to the
  // school (a new request) and to the sender (the answer or the decline), in the Schools category,
  // whose e-mail is on by default and may be switched off.
  'school.trial-requested': mailed('schools', 'notice'),
  'school.trial-answered': mailed('schools', 'notice'),
  'school.trial-declined': mailed('schools', 'notice'),
  // Journey review P3-10 (ADR 0087): a school's owner asks a member to teach there; they accept or decline.
  'school.instructor-invited': mailed('schools', 'notice'),
  // Review 2026-11-13 (ADR 0088): someone names you, or your organization, on their content (a
  // member, an instructor, an examiner, an issuer, an administrator). An account notice: consent
  // about your own data, so its e-mail is never switched off.
  'naming.requested': mailed('account', 'notice'),
  // M22: a paid subscription in test mode (docs/adr/0025-billing.md; DEFAULT M22, question 6): in
  // the Billing category, e-mailed always, as security and account notices are.
  'billing.started': mailed('billing', 'notice'),
  'billing.cancel-scheduled': mailed('billing', 'notice'),
  'billing.resumed': mailed('billing', 'notice'),
  'billing.payment-failed': mailed('billing', 'notice'),
  'billing.payment-recovered': mailed('billing', 'notice'),
  'billing.ended': mailed('billing', 'notice'),
  // M23 (docs/adr/0026-federation-billing.md): a change of plan or billing period, in the Billing
  // category (never off); a Federation trial's start, its reminders 14 and 7 days before its end and
  // its end, to the organization's admins in the Plan category (e-mail on by default, may be off;
  // DEFAULT M23, question 5).
  'billing.plan-changed': mailed('billing', 'notice'),
  'billing.change-scheduled': mailed('billing', 'notice'),
  // ADR 0106: each payment with its amount, and money given back.
  'billing.payment-received': mailed('billing', 'notice'),
  'billing.refunded': mailed('billing', 'notice'),
  'federation.trial-started': mailed('plan', 'notice'),
  'federation.trial-ending': mailed('plan', 'notice'),
  'federation.trial-ended': mailed('plan', 'notice'),
  // M25: governance (docs/adr/0028-governance.md; DEFAULT M25, question 6). A nomination and its
  // answer are between a teacher and a student (Teachers and students); a succession request and
  // its decision change who administers a school, so they are account notices whose e-mail is never
  // switched off; reports, appeals and proposals are reviews.
  'succession.nominated': mailed('teaching', 'notice'),
  'succession.answered': mailed('teaching', 'notice'),
  'succession.revoked': mailed('teaching', 'notice'),
  'succession.requested': mailed('account', 'notice'),
  'succession.decided': mailed('account', 'notice'),
  'dispute.decided': mailed('review', 'notice'),
  'appeal.decided': mailed('review', 'notice'),
  'proposal.decided': mailed('review', 'notice'),
  'case.question': mailed('review', 'notice'),
  // ADR 0048: the weekly digest of the kung fu family.
  'family.digest': mailed('family', 'notice'),
} as const satisfies Record<NotificationTemplateName, CatalogEntry>;

export type NotificationKind = keyof typeof NOTIFICATION_CATALOG;

export function isNotificationKind(kind: string): kind is NotificationKind {
  return Object.hasOwn(NOTIFICATION_CATALOG, kind);
}

export function catalogEntry(kind: NotificationKind): CatalogEntry {
  return NOTIFICATION_CATALOG[kind];
}

export function isNotificationCategory(value: unknown): value is NotificationCategory {
  return typeof value === 'string' && (NOTIFICATION_CATEGORIES as readonly string[]).includes(value);
}

/** The kinds of a category, for the dashboard's filter. */
export function kindsOf(category: NotificationCategory): NotificationKind[] {
  return (Object.keys(NOTIFICATION_CATALOG) as NotificationKind[]).filter((kind) => NOTIFICATION_CATALOG[kind].category === category);
}

/**
 * Whether a kind is e-mailed to an account (In scope 2, 3): it has an e-mail channel, and its
 * category cannot be switched off, or the account's choice says yes, or without a choice the kind's
 * default. `choice` is the account's notification_preference.email for the category, if any.
 */
export function emailWanted(kind: NotificationKind, choice: boolean | undefined): boolean {
  const entry = NOTIFICATION_CATALOG[kind];
  if (entry.email === null) return false;
  if (!CATEGORIES[entry.category].optOut) return true;
  return choice ?? entry.emailDefault;
}
