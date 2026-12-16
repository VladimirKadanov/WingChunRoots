// Trial lesson inquiries (milestone M21; Phase 2 "Trial lesson inquiry flow"; docs/adr/0024-trial-lessons.md).
//
// The sender's side (a signed-in adult account: a confirmed address, the sign-up confirmations of
// the current versions, 18 or older among them, and a profile, whose primary name the school sees):
//   trial.options     what the request form of a public school offers: whether this account may
//                     send one now and why not, the name and the contact details the school would see
//   trial.request     sends one: preferred days or times (optional), a message (optional, at most
//                     TRIAL_MESSAGE_MAX), the contact the school may use (the account's e-mail, or a
//                     phone typed into the form). DEFAULT M21 (question 3): one open inquiry per sender
//                     and school, at most TRIAL_DAILY_LIMIT in 24 hours, never at one's own school, and
//                     only at a school v_public_school shows (on the map: pin allowed, not hidden by M20)
//   trial.mine        the account's own inquiries with their state and the school's reply
//
// The school's side (its listing account and the admins of the active organizations the school
// accepted a link from; DEFAULT M21, question 4):
//   trial.inbox       the inquiries of one school, with the sender's name and chosen contact
//   trial.answer      marks one answered, with an optional short reply the sender is told
//   trial.decline     declines one, with an optional reason the sender is told
//   trial.close       closes one (open or answered); the sender is not told
//
// The sender can also take a request back (review 2026-11, docs/adr/0032-retention-and-withdrawal.md):
//   trial.withdraw    withdraws one of their own open requests: its state becomes `withdrawn` and the
//                     name, contact, times and message are removed at once (the row stays, without
//                     personal data, until its retention ends); the school is not told, its inbox
//                     shows the request as withdrawn. A request that nobody answered is closed and
//                     scrubbed the same way after TRIAL_OPEN_INQUIRY_DAYS (retention-records.ts).
//
// Nobody else reads an inquiry: not another account, not staff (DEFAULT M21, question 4), not a
// public DTO, a cache or a log. Audit rows and notices carry ids and states only, never the
// sender's name, contact or message. A new inquiry tells the school (school.trial-requested, in the
// opt-out Schools category: in the dashboard always, by e-mail unless switched off) and adds one to
// the school's trial counter of the day (school-stats.ts); an answer or a decline tells the sender.
// Inquiries are deleted TRIAL_INQUIRY_RETENTION_DAYS after they closed (purgeOldTrialData in
// retention.ts, the daily job; DEFAULT M21, question 5).

import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import * as z from 'zod';

import { writeAudit } from '../audit';
import { requireUser } from '../auth/guards';
import { isStaffRole, type Principal } from '../auth/principal';
import { getDb } from '../db';
import { schoolScheduleSlot, trialInquiry } from '../db/schema';
import {
  TRIAL_CONTACT_METHODS,
  TRIAL_DAILY_LIMIT,
  TRIAL_INQUIRY_RETENTION_DAYS,
  TRIAL_INQUIRY_STATUSES,
  TRIAL_MESSAGE_MAX,
  TRIAL_PREFERRED_MAX,
  TRIAL_REPLY_MAX,
} from '../db/schema/common';
import type { Executor } from '../entitlements/access';
import type { LedgerHandle } from '../erasure-ledger';
import type { Transaction } from '../jobs/outbox';
import { missingRequiredConsents } from './consent';
import type { RequestMeta } from './context';
import { isServiceError, pgErrorOf, ServiceError } from './errors';
import { beginLedgerOrRefuse } from './ledger-guard';
import { notify, notifyEach } from './notify';
import { coManagerOf } from './school-managers';
import { organizationAdminsOf } from './school-activity';
import { WEEKDAY_LABELS } from './school-schedule';
import { countSchoolEvent } from './school-stats';

export { TRIAL_DAILY_LIMIT, TRIAL_INQUIRY_RETENTION_DAYS, TRIAL_MESSAGE_MAX, TRIAL_PREFERRED_MAX, TRIAL_REPLY_MAX };
export type TrialStatus = (typeof TRIAL_INQUIRY_STATUSES)[number];
export type TrialContactMethod = (typeof TRIAL_CONTACT_METHODS)[number];

export const TRIAL_STATUS_LABELS: Record<TrialStatus, string> = {
  open: 'Waiting for the school',
  answered: 'Answered',
  declined: 'Declined',
  closed: 'Closed',
  withdrawn: 'Withdrawn',
};

const NO_SCHOOL = 'No such school.';
/** Stands for "no listing account" where a query excludes the owner. */
const NIL_UUID = '00000000-0000-0000-0000-000000000000';
const NO_INQUIRY = 'No such trial lesson request.';
const PHONE = /^\+?[0-9 ()./-]{5,40}$/;
/** A phone the school can dial: at least five digits among the separators. */
const PHONE_DIGITS = /(?:\d\D*){5}/;

const text = (max: number, message: string) =>
  z
    .string()
    .max(max * 2, { error: message })
    .transform((s) => s.normalize('NFC').replace(/\r\n?/g, '\n').trim())
    .refine((s) => s.length <= max, { error: message })
    .nullish()
    .transform((s) => (s ? s : null));

export const trialOptionsInput = z.object({ slug: z.string().trim().min(1).max(120).regex(/^[a-z0-9-]+$/, { error: NO_SCHOOL }) });

export const trialRequestInput = z
  .object({
    schoolId: z.uuid({ error: NO_SCHOOL }),
    preferredTimes: text(TRIAL_PREFERRED_MAX, `Use at most ${TRIAL_PREFERRED_MAX} characters.`),
    // Role replay 2026-11-25 (P3-2): classes of the school's timetable that suit the sender (its
    // slot ids); they open the preferred times the school reads.
    classes: z.array(z.uuid({ error: 'Choose classes from the timetable.' })).max(20, { error: 'Choose classes from the timetable.' }).optional(),
    message: text(TRIAL_MESSAGE_MAX, `Use at most ${TRIAL_MESSAGE_MAX} characters.`),
    contactMethod: z.enum(TRIAL_CONTACT_METHODS, { error: 'Choose how the school may reach you.' }),
    // Read only when the contact is by phone: a value left in the field after choosing e-mail is ignored.
    phone: z.string().max(1000, { error: 'Use at most 40 characters.' }).nullish(),
  })
  .transform((input) => ({ ...input, phone: input.contactMethod === 'phone' && input.phone ? input.phone.normalize('NFC').trim() || null : null }))
  .superRefine((input, ctx) => {
    if (input.contactMethod !== 'phone') return;
    if (!input.phone) ctx.addIssue({ code: 'custom', path: ['phone'], message: 'Give the phone number the school may call.' });
    else if (input.phone.length > 40) ctx.addIssue({ code: 'custom', path: ['phone'], message: 'Use at most 40 characters.' });
    else if (!PHONE.test(input.phone) || !PHONE_DIGITS.test(input.phone)) ctx.addIssue({ code: 'custom', path: ['phone'], message: 'Use digits, spaces and + ( ) - only.' });
  });
export type TrialRequestInput = z.input<typeof trialRequestInput>;

export const trialInboxInput = z.object({
  schoolId: z.uuid({ error: NO_SCHOOL }),
  status: z.enum(['all', ...TRIAL_INQUIRY_STATUSES]).default('all'),
});
export const trialAnswerInput = z.object({ inquiryId: z.uuid({ error: NO_INQUIRY }), reply: text(TRIAL_REPLY_MAX, `Use at most ${TRIAL_REPLY_MAX} characters.`) });
export const trialDeclineInput = z.object({ inquiryId: z.uuid({ error: NO_INQUIRY }), reason: text(TRIAL_REPLY_MAX, `Use at most ${TRIAL_REPLY_MAX} characters.`) });
export const trialCloseInput = z.object({ inquiryId: z.uuid({ error: NO_INQUIRY }) });
export const trialWithdrawInput = z.object({ inquiryId: z.uuid({ error: NO_INQUIRY }) });

function fieldErrors(error: z.ZodError): ServiceError {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) fields[String(issue.path[0] ?? 'form')] ??= issue.message;
  return new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', fields);
}

// --- Shared reads --------------------------------------------------------------------------------

interface PublicSchoolRow extends Record<string, unknown> {
  id: string;
  slug: string;
  name: string;
  owner: string | null;
  first_trial_free: boolean;
  location_privacy: 'exact' | 'city_only';
}

/** A school v_public_school shows (on the public map and list), with its listing account. */
async function publicSchool(db: Executor, where: { id: string } | { slug: string }): Promise<PublicSchoolRow | null> {
  const condition = 'id' in where ? sql`v.id = ${where.id}::uuid` : sql`v.slug = ${where.slug}`;
  const result = await db.execute<PublicSchoolRow>(sql`
    SELECT v.id, v.slug, v.name, s.created_by_user_id AS owner, s.first_trial_free, s.location_privacy
      FROM v_public_school v JOIN school s ON s.id = v.id
     WHERE ${condition}`);
  return result.rows[0] ?? null;
}

/** The primary name of the account's own profile, which the school sees; null without a profile. */
async function senderNameOf(db: Executor, userId: string): Promise<string | null> {
  const result = await db.execute<{ value: string }>(sql`
    SELECT pn.value FROM person p JOIN person_name pn ON pn.person_id = p.id AND pn.is_primary
     WHERE p.claimed_by_user_id = ${userId}::uuid AND p.deleted_at IS NULL
     ORDER BY p.created_at, p.id LIMIT 1`);
  return result.rows[0]?.value ?? null;
}

/** Why an account may not send a request now, or null when it may (the order of the checks). */
type Refusal = 'unconfirmed' | 'no_profile' | 'own_school' | 'open' | 'limit';

const REFUSAL_TEXT: Record<Refusal, string> = {
  unconfirmed: 'Confirm your e-mail address and the confirmations of sign-up (18 or older among them) first.',
  no_profile: 'Set up your profile first: the school sees the name of your profile.',
  own_school: 'This is your own school or one your organization lists, so there is no trial lesson to request.',
  open: 'You already have a request at this school that waits for an answer. It is in your trial lesson requests.',
  limit: `You have sent ${TRIAL_DAILY_LIMIT} trial lesson requests in the last 24 hours. Send the next one later.`,
};

async function sentInLastDay(db: Executor, userId: string): Promise<number> {
  const result = await db.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM trial_inquiry WHERE sender_user_id = ${userId}::uuid AND created_at > now() - interval '24 hours'`);
  return result.rows[0]?.n ?? 0;
}

async function openInquiryOf(db: Executor, schoolId: string, userId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: trialInquiry.id })
    .from(trialInquiry)
    .where(and(eq(trialInquiry.schoolId, schoolId), eq(trialInquiry.senderUserId, userId), eq(trialInquiry.status, 'open')));
  return row?.id ?? null;
}

async function refusalOf(db: Executor, p: Principal, s: PublicSchoolRow): Promise<{ refusal: Refusal | null; name: string | null; openId: string | null }> {
  const name = await senderNameOf(db, p.user.id);
  if (!p.user.emailVerified || (await missingRequiredConsents(db as never, p.user.id)).length > 0) return { refusal: 'unconfirmed', name, openId: null };
  if (!name) return { refusal: 'no_profile', name, openId: null };
  // Its own school: the listing account, or an admin of an organization the school accepted, who
  // handles the school's requests and would answer their own (DEFAULT M21, question 3).
  if (s.owner === p.user.id || (await organizationAdminsOf(db, s.id, s.owner ?? NIL_UUID)).some((a) => a.userId === p.user.id)) {
    return { refusal: 'own_school', name, openId: null };
  }
  const openId = await openInquiryOf(db, s.id, p.user.id);
  if (openId) return { refusal: 'open', name, openId };
  if ((await sentInLastDay(db, p.user.id)) >= TRIAL_DAILY_LIMIT) return { refusal: 'limit', name, openId: null };
  return { refusal: null, name, openId: null };
}

// --- The sender's side ---------------------------------------------------------------------------

export interface TrialOptions {
  /** privateClub: a city-only school ("Private club, by invitation"), whose request reads "Ask to
   * visit" (role replay 2026-11-25, P3-7). */
  school: { id: string; slug: string; name: string; firstTrialFree: boolean; privateClub: boolean };
  /** `sign_in` without a session; `ready` when this account may send a request now. */
  state: 'sign_in' | 'ready' | Refusal;
  /** Why not, in a sentence (null when ready or not signed in). */
  reason: string | null;
  /** The open request at this school (state `open`). */
  openInquiryId: string | null;
  /** What the school would see: the profile's name and the account's e-mail (signed in only). */
  sender: { name: string | null; email: string } | null;
  limits: { message: number; preferred: number; perDay: number };
  /** Role replay 2026-11-25 (P3-2): the school's weekly classes, to tick on the form. */
  classes: { id: string; label: string }[];
}

/** One class of the timetable as the form and the school read it: "Tuesday 18:30–20:00, Adults". */
const classLine = (slot: { weekday: number; startsAt: string; endsAt: string; label: string | null }) =>
  `${WEEKDAY_LABELS[slot.weekday as keyof typeof WEEKDAY_LABELS] ?? 'Day'} ${slot.startsAt.slice(0, 5)}–${slot.endsAt.slice(0, 5)}${slot.label ? `, ${slot.label}` : ''}`;

async function classesOf(db: Executor, schoolId: string, ids?: readonly string[]): Promise<{ id: string; label: string }[]> {
  if (ids && ids.length === 0) return [];
  const rows = await db
    .select({ id: schoolScheduleSlot.id, weekday: schoolScheduleSlot.weekday, startsAt: schoolScheduleSlot.startsAt, endsAt: schoolScheduleSlot.endsAt, label: schoolScheduleSlot.label })
    .from(schoolScheduleSlot)
    .where(and(eq(schoolScheduleSlot.schoolId, schoolId), ...(ids ? [inArray(schoolScheduleSlot.id, [...ids])] : [])))
    .orderBy(asc(schoolScheduleSlot.weekday), asc(schoolScheduleSlot.startsAt), asc(schoolScheduleSlot.position), asc(schoolScheduleSlot.id));
  return rows.map((r) => ({ id: r.id, label: classLine(r) }));
}

const LIMITS = { message: TRIAL_MESSAGE_MAX, preferred: TRIAL_PREFERRED_MAX, perDay: TRIAL_DAILY_LIMIT };

/** trial.options: see the top of this file. 404 for a school that is not public. */
export async function trialOptions(principal: Principal | null, raw: z.input<typeof trialOptionsInput>): Promise<TrialOptions> {
  const parsed = trialOptionsInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError('NOT_FOUND', NO_SCHOOL);
  const db = getDb();
  const s = await publicSchool(db, { slug: parsed.data.slug });
  if (!s) throw new ServiceError('NOT_FOUND', NO_SCHOOL);
  const schoolView = { id: s.id, slug: s.slug, name: s.name, firstTrialFree: s.first_trial_free, privateClub: s.location_privacy === 'city_only' };
  const classes = await classesOf(db, s.id);
  if (!principal) return { school: schoolView, state: 'sign_in', reason: null, openInquiryId: null, sender: null, limits: LIMITS, classes };
  const { refusal, name, openId } = await refusalOf(db, principal, s);
  return {
    school: schoolView,
    state: refusal ?? 'ready',
    reason: refusal ? REFUSAL_TEXT[refusal] : null,
    openInquiryId: openId,
    sender: { name, email: principal.user.email },
    limits: LIMITS,
    classes,
  };
}

export interface TrialSent {
  id: string;
  schoolId: string;
  slug: string;
  status: TrialStatus;
}

/** trial.request: see the top of this file. */
export async function requestTrial(principal: Principal | null, raw: TrialRequestInput, meta: RequestMeta): Promise<TrialSent> {
  const p = requireUser(principal);
  const parsed = trialRequestInput.safeParse(raw);
  if (!parsed.success) throw fieldErrors(parsed.error);
  const input = parsed.data;
  const db = getDb();
  try {
    return await db.transaction(async (tx) => {
      // One sender at a time: the open check and the daily count hold for two requests at once.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`trial.request:${p.user.id}`}, 0))`);
      const s = await publicSchool(tx, { id: input.schoolId });
      if (!s) throw new ServiceError('NOT_FOUND', 'This school is not on the public map now, so it takes no trial lesson requests.');
      const { refusal, name } = await refusalOf(tx, p, s);
      if (refusal === 'limit') throw new ServiceError('TOO_MANY_REQUESTS', REFUSAL_TEXT.limit);
      if (refusal === 'unconfirmed') throw new ServiceError('FORBIDDEN', REFUSAL_TEXT.unconfirmed);
      if (refusal) throw new ServiceError('CONFLICT', REFUSAL_TEXT[refusal]);
      const contactValue = input.contactMethod === 'phone' ? input.phone! : p.user.email;
      // The ticked classes first, then what the sender typed, within the one field's limit.
      const wanted = [...new Set(input.classes ?? [])];
      const chosen = await classesOf(tx, s.id, wanted);
      if (chosen.length !== wanted.length) throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', { classes: 'The timetable changed. Choose the classes again.' });
      const preferredTimes = [...chosen.map((c) => c.label), ...(input.preferredTimes ? [input.preferredTimes] : [])].join('; ') || null;
      if (preferredTimes && preferredTimes.length > TRIAL_PREFERRED_MAX) {
        throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', { classes: `Together with the other times, use at most ${TRIAL_PREFERRED_MAX} characters: choose fewer classes or shorten the times.` });
      }
      const [created] = await tx
        .insert(trialInquiry)
        .values({
          schoolId: s.id,
          senderUserId: p.user.id,
          senderName: name!.slice(0, 200),
          contactMethod: input.contactMethod,
          contactValue,
          preferredTimes,
          message: input.message,
        })
        .returning({ id: trialInquiry.id });
      const id = created!.id;
      await writeAudit(tx, {
        action: 'trial.request',
        actorUserId: p.user.id,
        actorRole: p.user.role,
        subjectType: 'trial_inquiry',
        subjectId: id,
        after: { status: 'open', schoolId: s.id, contactMethod: input.contactMethod },
        requestId: meta.requestId,
        ipHmac: meta.ipHmac,
      });
      // The school's counter of the day (school stats): never the visits of staff (DEFAULT M21, question 7).
      if (!isStaffRole(p.user.role)) await countSchoolEvent(tx, s.id, 'trial_inquiry');
      const payload = { schoolId: s.id, inquiryId: id, name: s.name };
      if (s.owner) await notify(tx, s.owner, 'school.trial-requested', payload, { key: `school.trial-requested:${id}` });
      // One notice per admin, also for an admin of two linked organizations.
      const admins = new Set((await organizationAdminsOf(tx, s.id, s.owner ?? NIL_UUID)).map((a) => a.userId));
      for (const adminId of admins) {
        if (adminId === p.user.id) continue;
        await notifyEach(tx, [adminId], 'school.trial-requested', payload, { key: `school.trial-requested:${id}:${adminId}` });
      }
      return { id, schoolId: s.id, slug: s.slug, status: 'open' as const };
    });
  } catch (error) {
    if (pgErrorOf(error)?.constraint === 'trial_inquiry_one_open_key') throw new ServiceError('CONFLICT', REFUSAL_TEXT.open);
    throw error;
  }
}

export interface OwnTrialInquiry {
  id: string;
  school: { id: string; slug: string; name: string; public: boolean };
  status: TrialStatus;
  statusLabel: string;
  preferredTimes: string | null;
  message: string | null;
  contactMethod: TrialContactMethod;
  /** The contact the sender chose: their own data. Null once the request was withdrawn or scrubbed. */
  contactValue: string | null;
  /** The school's reply (answered) or reason (declined). */
  reply: string | null;
  /** True once the request's name, contact, times and message were removed (withdrawn, or closed unanswered after 90 days). */
  scrubbed: boolean;
  createdAt: string;
  closedAt: string | null;
  /**
   * Journey review P3-1: an answered request at least TRIAL_TEACHER_NUDGE_DAYS old, from someone
   * who names no teacher yet: the page asks "Started training? Name your teacher".
   */
  nameYourTeacher: boolean;
}

/** P3-1: how long after the school's answer the visitor is asked whether they started training. */
export const TRIAL_TEACHER_NUDGE_DAYS = 14;

/** trial.mine: the account's own requests, the newest first. */
export async function myTrialInquiries(principal: Principal | null): Promise<{ inquiries: OwnTrialInquiry[] }> {
  const p = requireUser(principal);
  const result = await getDb().execute<{
    id: string;
    school_id: string;
    slug: string;
    name: string;
    public: boolean;
    status: TrialStatus;
    preferred_times: string | null;
    message: string | null;
    contact_method: TrialContactMethod;
    contact_value: string | null;
    reply: string | null;
    scrubbed: boolean;
    created_at: Date | string;
    closed_at: Date | string | null;
    nudge: boolean;
  }>(sql`
    SELECT t.id, s.id AS school_id, s.slug, s.name, v.id IS NOT NULL AS public, t.status, t.preferred_times, t.message,
           t.contact_method, t.contact_value, t.reply, t.scrubbed_at IS NOT NULL AS scrubbed, t.created_at, t.closed_at,
           (t.status = 'answered' AND t.closed_at <= now() - make_interval(days => ${TRIAL_TEACHER_NUDGE_DAYS})
             AND NOT EXISTS (SELECT 1 FROM person me JOIN teaching_relationship r ON r.student_person_id = me.id
                              WHERE me.claimed_by_user_id = ${p.user.id}::uuid AND me.deleted_at IS NULL
                                AND r.status IN ('pending_teacher', 'awaiting_claim', 'under_review', 'verified', 'in_arbitration'))) AS nudge
      FROM trial_inquiry t JOIN school s ON s.id = t.school_id LEFT JOIN v_public_school v ON v.id = s.id
     WHERE t.sender_user_id = ${p.user.id}::uuid
     ORDER BY t.created_at DESC, t.id DESC
     LIMIT 200`);
  return {
    inquiries: result.rows.map((r) => ({
      id: r.id,
      school: { id: r.school_id, slug: r.slug, name: r.name, public: r.public },
      status: r.status,
      statusLabel: TRIAL_STATUS_LABELS[r.status],
      preferredTimes: r.preferred_times,
      message: r.message,
      contactMethod: r.contact_method,
      contactValue: r.contact_value,
      reply: r.reply,
      scrubbed: r.scrubbed,
      createdAt: new Date(r.created_at).toISOString(),
      closedAt: r.closed_at === null ? null : new Date(r.closed_at).toISOString(),
      nameYourTeacher: r.nudge === true,
    })),
  };
}

// --- The school's side ---------------------------------------------------------------------------

/** Whether the account may handle the school's requests: its listing account, or an admin of a linked organization. */
async function schoolHandler(db: Executor, schoolId: string, userId: string): Promise<{ id: string; slug: string; name: string; owner: string | null; role: 'owner' | 'organization' } | null> {
  const result = await db.execute<{ id: string; slug: string; name: string; owner: string | null }>(sql`
    SELECT s.id, s.slug, s.name, s.created_by_user_id AS owner FROM school s WHERE s.id = ${schoolId}::uuid AND s.deleted_at IS NULL`);
  const row = result.rows[0];
  if (!row) return null;
  if (row.owner === userId) return { ...row, role: 'owner' };
  // ADR 0098: a co-manager of the listing handles its requests like the listing account.
  const co = await db.execute<{ yes: boolean }>(sql`SELECT ${coManagerOf(sql`${row.id}::uuid`, userId)} AS yes`);
  if (co.rows[0]?.yes) return { ...row, role: 'owner' };
  const admins = await organizationAdminsOf(db, row.id, row.owner ?? NIL_UUID);
  return admins.some((a) => a.userId === userId) ? { ...row, role: 'organization' } : null;
}

export interface InboxInquiry {
  id: string;
  status: TrialStatus;
  statusLabel: string;
  /** Null once the request was withdrawn or scrubbed (review 2026-11). */
  senderName: string | null;
  contactMethod: TrialContactMethod;
  contactValue: string | null;
  preferredTimes: string | null;
  message: string | null;
  reply: string | null;
  /** True once the sender's name, contact, times and message were removed (withdrawn, or closed unanswered after 90 days). */
  scrubbed: boolean;
  createdAt: string;
  closedAt: string | null;
}

export interface TrialInbox {
  school: { id: string; slug: string; name: string };
  /** `owner` (the listing account) or `organization` (an admin of a linked organization). */
  role: 'owner' | 'organization';
  status: z.output<typeof trialInboxInput>['status'];
  counts: Record<TrialStatus, number>;
  inquiries: InboxInquiry[];
  /** The longest reply or reason. */
  limits: { reply: number };
}

/** trial.inbox: see the top of this file. 404 for anyone but the school's handlers. */
export async function trialInbox(principal: Principal | null, raw: z.input<typeof trialInboxInput>): Promise<TrialInbox> {
  const p = requireUser(principal);
  const parsed = trialInboxInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError('NOT_FOUND', NO_SCHOOL);
  const db = getDb();
  const handler = await schoolHandler(db, parsed.data.schoolId, p.user.id);
  if (!handler) throw new ServiceError('NOT_FOUND', NO_SCHOOL);
  const counted = await db.execute<{ status: TrialStatus; n: number }>(sql`
    SELECT status, count(*)::int AS n FROM trial_inquiry WHERE school_id = ${handler.id}::uuid GROUP BY status`);
  const counts: Record<TrialStatus, number> = { open: 0, answered: 0, declined: 0, closed: 0, withdrawn: 0 };
  for (const row of counted.rows) counts[row.status] = row.n;
  const status = parsed.data.status;
  const rows = await db
    .select()
    .from(trialInquiry)
    .where(and(eq(trialInquiry.schoolId, handler.id), status === 'all' ? undefined : eq(trialInquiry.status, status)))
    // Open first, then the newest.
    .orderBy(sql`(${trialInquiry.status} = 'open') DESC`, desc(trialInquiry.createdAt), desc(trialInquiry.id))
    .limit(200);
  return {
    school: { id: handler.id, slug: handler.slug, name: handler.name },
    role: handler.role,
    status,
    counts,
    limits: { reply: TRIAL_REPLY_MAX },
    inquiries: rows.map((r) => ({
      id: r.id,
      status: r.status,
      statusLabel: TRIAL_STATUS_LABELS[r.status],
      senderName: r.senderName,
      contactMethod: r.contactMethod,
      contactValue: r.contactValue,
      preferredTimes: r.preferredTimes,
      message: r.message,
      reply: r.reply,
      scrubbed: r.scrubbedAt !== null,
      createdAt: r.createdAt.toISOString(),
      closedAt: r.closedAt?.toISOString() ?? null,
    })),
  };
}

/** The open (or, for close, answered) inquiry that the account may handle, locked. */
async function handledInquiry(tx: Transaction, inquiryId: string, userId: string) {
  const [row] = await tx.select().from(trialInquiry).where(eq(trialInquiry.id, inquiryId)).for('update');
  if (!row) throw new ServiceError('NOT_FOUND', NO_INQUIRY);
  const handler = await schoolHandler(tx, row.schoolId, userId);
  if (!handler) throw new ServiceError('NOT_FOUND', NO_INQUIRY);
  return { row, handler };
}

export interface TrialHandled {
  id: string;
  schoolId: string;
  status: TrialStatus;
  /** True when it was already in that state (a second press): nothing changed, nobody was told again. */
  replayed: boolean;
}

async function decide(
  principal: Principal | null,
  inquiryId: string,
  to: 'answered' | 'declined' | 'closed',
  reply: string | null,
  meta: RequestMeta,
): Promise<TrialHandled> {
  const p = requireUser(principal);
  return getDb().transaction(async (tx) => {
    const { row, handler } = await handledInquiry(tx, inquiryId, p.user.id);
    if (row.status === to) return { id: row.id, schoolId: row.schoolId, status: row.status, replayed: true };
    const allowed = to === 'closed' ? row.status === 'open' || row.status === 'answered' : row.status === 'open';
    if (!allowed) throw new ServiceError('CONFLICT', `This request is ${TRIAL_STATUS_LABELS[row.status].toLowerCase()} already.`);
    await tx
      .update(trialInquiry)
      .set({ status: to, reply: to === 'closed' ? row.reply : reply, handledByUserId: p.user.id, closedAt: new Date(), updatedAt: new Date() })
      .where(eq(trialInquiry.id, row.id));
    await writeAudit(tx, {
      action: to === 'answered' ? 'trial.answer' : to === 'declined' ? 'trial.decline' : 'trial.close',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      subjectType: 'trial_inquiry',
      subjectId: row.id,
      before: { status: row.status },
      after: { status: to, schoolId: row.schoolId, withText: to !== 'closed' && reply !== null, by: handler.role },
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
    });
    const payload = { schoolId: handler.id, inquiryId: row.id, name: handler.name };
    if (to === 'answered') await notify(tx, row.senderUserId, 'school.trial-answered', { ...payload, reply }, { key: `school.trial-answered:${row.id}` });
    if (to === 'declined') await notify(tx, row.senderUserId, 'school.trial-declined', { ...payload, reason: reply }, { key: `school.trial-declined:${row.id}` });
    return { id: row.id, schoolId: row.schoolId, status: to, replayed: false };
  });
}

/** trial.answer: see the top of this file. */
export async function answerTrial(principal: Principal | null, raw: z.input<typeof trialAnswerInput>, meta: RequestMeta): Promise<TrialHandled> {
  requireUser(principal);
  const parsed = trialAnswerInput.safeParse(raw);
  if (!parsed.success) throw fieldErrors(parsed.error);
  return decide(principal, parsed.data.inquiryId, 'answered', parsed.data.reply, meta);
}

/** trial.decline: see the top of this file. */
export async function declineTrial(principal: Principal | null, raw: z.input<typeof trialDeclineInput>, meta: RequestMeta): Promise<TrialHandled> {
  requireUser(principal);
  const parsed = trialDeclineInput.safeParse(raw);
  if (!parsed.success) throw fieldErrors(parsed.error);
  return decide(principal, parsed.data.inquiryId, 'declined', parsed.data.reason, meta);
}

/** trial.close: see the top of this file. */
export async function closeTrial(principal: Principal | null, raw: z.input<typeof trialCloseInput>, meta: RequestMeta): Promise<TrialHandled> {
  requireUser(principal);
  const parsed = trialCloseInput.safeParse(raw);
  if (!parsed.success) throw fieldErrors(parsed.error);
  return decide(principal, parsed.data.inquiryId, 'closed', null, meta);
}

/** What a scrubbed request keeps of the sender: nothing (trial_inquiry_scrub_state). */
export const SCRUBBED_TRIAL_FIELDS = { senderName: null, contactValue: null, preferredTimes: null, message: null, reply: null } as const;

/**
 * trial.withdraw (review 2026-11, docs/adr/0032-retention-and-withdrawal.md): the sender takes back
 * their own open request. The request becomes `withdrawn` and the sender's name, contact, preferred
 * times and message go at once; the row stays, without personal data, until its retention ends. The
 * school is not told: its inbox shows a withdrawn request without a name. A second press is a no-op;
 * an answered, declined or closed request can no longer be withdrawn (the school has handled it);
 * another account's request is "no such request".
 */
export async function withdrawTrial(principal: Principal | null, raw: z.input<typeof trialWithdrawInput>, meta: RequestMeta): Promise<TrialHandled> {
  const p = requireUser(principal);
  const parsed = trialWithdrawInput.safeParse(raw);
  if (!parsed.success) throw fieldErrors(parsed.error);
  const ledger: { handle: LedgerHandle | null } = { handle: null };
  let result: TrialHandled;
  try {
    result = await getDb().transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(trialInquiry)
        .where(and(eq(trialInquiry.id, parsed.data.inquiryId), eq(trialInquiry.senderUserId, p.user.id)))
        .for('update');
      if (!row) throw new ServiceError('NOT_FOUND', NO_INQUIRY);
      if (row.status === 'withdrawn') return { id: row.id, schoolId: row.schoolId, status: row.status, replayed: true };
      if (row.scrubbedAt !== null) throw new ServiceError('CONFLICT', 'This request has ended and its details are already removed, so there is nothing to withdraw.');
      if (row.status !== 'open') throw new ServiceError('CONFLICT', `This request has been ${TRIAL_STATUS_LABELS[row.status].toLowerCase()}, so it cannot be withdrawn.`);
      // The ledger line goes down before the change, inside the transaction: when it cannot be written the request
      // stays as it is (src/server/erasure-ledger.ts), because a withdrawal that a restore cannot repeat is not one.
      ledger.handle = await beginLedgerOrRefuse('trial.withdraw', row.id, 'member');
      const now = new Date();
      await tx
        .update(trialInquiry)
        .set({ ...SCRUBBED_TRIAL_FIELDS, status: 'withdrawn', closedAt: now, scrubbedAt: now, updatedAt: now })
        .where(eq(trialInquiry.id, row.id));
      await writeAudit(tx, {
        action: 'trial.withdraw',
        actorUserId: p.user.id,
        actorRole: p.user.role,
        subjectType: 'trial_inquiry',
        subjectId: row.id,
        before: { status: 'open' },
        after: { status: 'withdrawn', schoolId: row.schoolId },
        requestId: meta.requestId,
        ipHmac: meta.ipHmac,
      });
      return { id: row.id, schoolId: row.schoolId, status: 'withdrawn' as const, replayed: false };
    });
  } catch (error) {
    // A refusal rolled it back for certain; any other failure leaves the line unconfirmed (replay asks before it repeats it).
    if (isServiceError(error)) await ledger.handle?.aborted();
    throw error;
  }
  await ledger.handle?.done();
  return result;
}

/** The number of open requests of each of these schools (the owner's school list). */
export async function openTrialCounts(db: Executor, schoolIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (schoolIds.length === 0) return out;
  const result = await db.execute<{ school_id: string; n: number }>(sql`
    SELECT school_id, count(*)::int AS n FROM trial_inquiry
     WHERE status = 'open' AND school_id = ANY (${sql`ARRAY[${sql.join(schoolIds.map((id) => sql`${id}::uuid`), sql`, `)}]`})
     GROUP BY school_id`);
  for (const row of result.rows) out.set(row.school_id, row.n);
  return out;
}
