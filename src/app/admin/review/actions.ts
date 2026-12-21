'use server';

// The Server Actions of the review queue (milestone M10a, In scope 4 and 5; M10b: arbitration):
// thin wrappers over review.assign, review.decide, review.note, review.arbitrate,
// archive.update, (M14) photos.remove and (review 2026-11) moderation.takeDown and
// moderation.restore (src/server/rpc/parity.ts), called
// in-process with this request's session, so the forms and /api/v1 run the same checks (the
// second factor, the roles, the assignment). Each mutation carries an idempotency key the page
// made for it, except the archival edit, which writes nothing when nothing changed. A failure
// comes back to its form; success reloads the case card or the record opened at its outcome note
// (`#outcome`, OutcomeNote in src/components/relationships/parts.tsx), which takes the focus.

import { randomBytes } from 'node:crypto';

import { headers } from 'next/headers';
import { redirect, unstable_rethrow } from 'next/navigation';

import { getAdminT } from '@/components/admin/i18n/server';
import { atOutcome } from '@/components/relationships/outcome-id';
import { textValue } from '@/lib/form-data';
import { type FormState, outcomeTarget } from '@/lib/form-state';
import { getRequestPrincipal } from '@/server/auth/web';
import { type FormPlace, formResult, postedByReact } from '@/server/forms/flash';
import { formStateFromFailure, rpcErrorCode } from '@/server/rpc/form';
import { serverClient } from '@/server/rpc/server';
import { ARBITRATE_FORM, ARCHIVE_FORM, askTeacherForm, type AssignMode, assignForm, checkCodeForm, DECIDE_FORM, GALLERY_REMOVE_FORM, NOTE_FORM, PHOTO_REMOVE_FORM, RESTORE_FORM, SCHOOL_PHOTO_REMOVE_FORM, TAKEDOWN_FORM, triageForm } from './form-ids';
import { translateState } from './text';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^[A-Za-z0-9_-]{8,64}$/;
const SLUG = /^[a-z0-9-]{1,120}$/;

const casePage = (id: string) => (UUID.test(id) ? `/admin/review/${id}` : '/admin/review');
const key = (form: FormData) => {
  const value = textValue(form, 'idempotencyKey', 64);
  return KEY.test(value) ? value : '';
};

/**
 * The case card or the record opened at its outcome note (#outcome). `n` is new for every change:
 * the page keys the note by it, so a second note or save in a row shows a new note, which takes
 * the focus again (FocusOnShow focuses an element when React mounts it).
 */
const doneAt = (page: string, done: string) => atOutcome(`${page}?done=${done}&n=${randomBytes(6).toString('base64url')}`);

async function client() {
  return serverClient(await headers(), await getRequestPrincipal());
}

/**
 * A refusal back to its form, in the control panel's language (docs/adr/0043-admin-bulgarian.md):
 * translated here for React, which renders the returned state; a plain form post keeps the English
 * state for the page, which translates it when it reads it back (readFormResult), so the kept
 * cookie stays small.
 */
async function refused(place: FormPlace, state: FormState): Promise<FormState> {
  return formResult(place, (await postedByReact()) ? translateState(await getAdminT(), state) : state);
}

function signInAgain(page: string): never {
  redirect(`/sign-in?next=${encodeURIComponent(page)}`);
}

/**
 * "Assign to me", "Unassign" and an administrator's "Assign" (review.assign). The form says which
 * (`mode`): only "Unassign" sends no reviewer (review.assign's null). "Assign" without a reviewer
 * chosen is refused here, before the procedure, with the field's own message (M10a review,
 * screens-1): it never reaches review.assign as null, which would unassign the case.
 */
export async function assignCaseAction(_previous: FormState, form: FormData): Promise<FormState> {
  const caseId = textValue(form, 'caseId', 40);
  const sent = textValue(form, 'mode', 10);
  const mode: AssignMode = sent === 'none' || sent === 'choose' ? sent : 'self';
  const formName = assignForm(mode);
  const assignee = textValue(form, 'assigneeId', 40);
  const page = casePage(caseId);
  if (mode !== 'none' && !UUID.test(assignee)) {
    const message = 'Choose a reviewer from the list.';
    // "Assign to me" has no field of its own: its message says it.
    const state: FormState =
      mode === 'choose' ? { status: 'error', message: 'Check the highlighted fields.', fields: { assigneeId: message }, values: { caseId } } : { status: 'error', message, values: { caseId } };
    return refused({ form: formName, page, anchor: outcomeTarget(formName, state, true) }, state);
  }
  try {
    await (await client()).review.assign({ caseId, assigneeId: mode === 'none' ? null : assignee, idempotencyKey: key(form) });
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') signInAgain(page);
    const state = formStateFromFailure(error, { caseId, ...(mode === 'choose' ? { assigneeId: assignee } : {}) });
    return refused({ form: formName, page, anchor: outcomeTarget(formName, state, true) }, state);
  }
  redirect(doneAt(page, mode === 'none' ? 'unassigned' : 'assigned'));
}

/** "Verify", "Refuse" and "Ask for more information" (review.decide). */
export async function decideCaseAction(_previous: FormState, form: FormData): Promise<FormState> {
  const caseId = textValue(form, 'caseId', 40);
  const decision = textValue(form, 'decision', 20);
  const reason = textValue(form, 'reason', 4000);
  // Review 2026-11: the box of an upheld report; off unless ticked.
  const takeDown = textValue(form, 'takeDown', 4) === 'on';
  // M11: the version of the school listing the card showed (review.decide refuses a newer one).
  const schoolVersion = textValue(form, 'schoolVersion', 24);
  // M15: the version of the organization's application the card showed (the same check).
  const organizationVersion = textValue(form, 'organizationVersion', 24);
  // Review 2026-11-14: the plain choice a verify of a claim about a teacher with an unknown life
  // status asks for ("established" or "not_established"); empty for every other decision.
  const deceasedSent = textValue(form, 'deceased', 20);
  const deceased = deceasedSent === 'established' || deceasedSent === 'not_established' ? deceasedSent : null;
  // ADR 0089 (an impersonation report): suspend the account that held the profile, on an upheld
  // report (decision 5, the box is ticked in advance); "could not be settled", on one not upheld.
  const suspend = decision === 'verify' && textValue(form, 'suspend', 4) === 'on';
  const unsettled = decision === 'reject' && textValue(form, 'unsettled', 4) === 'on';
  const page = casePage(caseId);
  try {
    await (await client()).review.decide({
      caseId,
      decision: decision === 'verify' || decision === 'reject' || decision === 'needs_info' ? decision : ('' as 'verify'),
      reason: reason || null,
      idempotencyKey: key(form),
      ...(takeDown ? { takeDown: true } : {}),
      ...(schoolVersion ? { schoolVersion } : {}),
      ...(organizationVersion ? { organizationVersion } : {}),
      ...(deceased ? { deceased } : {}),
      ...(suspend ? { suspend: true } : {}),
      ...(unsettled ? { unsettled: true } : {}),
    });
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') signInAgain(page);
    const state = formStateFromFailure(error, { caseId, decision, reason, ...(takeDown ? { takeDown: 'on' } : {}), ...(deceased ? { deceased } : {}), ...(decision === 'verify' ? { suspend: suspend ? 'on' : 'off' } : {}), ...(unsettled ? { unsettled: 'on' } : {}) });
    return refused({ form: `${DECIDE_FORM}-${decision}`, page, anchor: outcomeTarget(`${DECIDE_FORM}-${decision}`, state, true) }, state);
  }
  redirect(doneAt(page, decision === 'verify' ? 'verified' : decision === 'reject' ? 'refused' : 'asked'));
}

/** "Add the note" (review.note): an internal note, for reviewers only. */
export async function addNoteAction(_previous: FormState, form: FormData): Promise<FormState> {
  const caseId = textValue(form, 'caseId', 40);
  const body = textValue(form, 'body', 4000);
  const page = casePage(caseId);
  try {
    await (await client()).review.note({ caseId, body, idempotencyKey: key(form) });
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') signInAgain(page);
    const state = formStateFromFailure(error, { caseId, body });
    return refused({ form: NOTE_FORM, page, anchor: outcomeTarget(NOTE_FORM, state, true) }, state);
  }
  // The note's confirmation sits in the Notes section, under the new note (screens-5).
  redirect(doneAt(page, 'noted'));
}

/** "Ask <teacher> to confirm" (review.askTeacher, ADR 0067): one verified teacher of the claimed record. */
export async function askTeacherAction(_previous: FormState, form: FormData): Promise<FormState> {
  const caseId = textValue(form, 'caseId', 40);
  const relationshipId = textValue(form, 'relationshipId', 40);
  const page = casePage(caseId);
  const formId = askTeacherForm(UUID.test(relationshipId) ? relationshipId : 'none');
  try {
    await (await client()).review.askTeacher({ caseId, relationshipId });
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') signInAgain(page);
    const state = formStateFromFailure(error, { caseId, relationshipId });
    return refused({ form: formId, page, anchor: outcomeTarget(formId, state, true) }, state);
  }
  redirect(doneAt(page, 'teacher-asked'));
}

/**
 * ADR 0089: the moderators' first check of an impersonation report (identity.triage): "Hold the
 * profile" (the report is credible) or "Close the report" with the reason the reporter reads.
 */
export async function triageIdentityAction(_previous: FormState, form: FormData): Promise<FormState> {
  const caseId = textValue(form, 'caseId', 40);
  const outcome = textValue(form, 'outcome', 10) === 'close' ? 'close' : 'hold';
  const reason = textValue(form, 'reason', 4000);
  const page = casePage(caseId);
  const formId = triageForm(outcome);
  try {
    await (await client()).identity.triage({ caseId, outcome, reason: reason || null, idempotencyKey: key(form) });
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') signInAgain(page);
    const state = formStateFromFailure(error, { caseId, outcome, reason });
    return refused({ form: formId, page, anchor: outcomeTarget(formId, state, true) }, state);
  }
  redirect(doneAt(page, outcome === 'hold' ? 'identity-held' : 'identity-closed'));
}

/** ADR 0089: "I saw the code on the page" (identity.checkCode; an administrator). */
export async function checkIdentityCodeAction(_previous: FormState, form: FormData): Promise<FormState> {
  const caseId = textValue(form, 'caseId', 40);
  const codeId = textValue(form, 'codeId', 40);
  const page = casePage(caseId);
  const formId = checkCodeForm(UUID.test(codeId) ? codeId : 'none');
  try {
    await (await client()).identity.checkCode({ codeId });
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') signInAgain(page);
    const state = formStateFromFailure(error, { caseId, codeId });
    return refused({ form: formId, page, anchor: outcomeTarget(formId, state, true) }, state);
  }
  redirect(doneAt(page, 'identity-code-checked'));
}

/** "Save the record" of the archival edit (archive.update; an archivist or an administrator). */
export async function archiveUpdateAction(_previous: FormState, form: FormData): Promise<FormState> {
  const values: Record<string, string> = {};
  for (const name of ['personId', 'slug', 'primaryName', 'originalName', 'originalLang', 'jyutping', 'pinyin', 'aliases', 'birthYear', 'deathYear', 'era', 'lifeStatus', 'consentBy', 'consentNote', 'bio', 'reason'] as const) {
    const value = textValue(form, name, name === 'bio' ? 40000 : name === 'reason' ? 4000 : name === 'aliases' ? 2000 : name === 'consentNote' ? 1000 : 300);
    if (value) values[name] = value;
  }
  const evidenceIds = form
    .getAll('evidenceIds')
    .filter((v): v is string => typeof v === 'string' && UUID.test(v))
    .slice(0, 20);
  const slug = SLUG.test(values.slug ?? '') ? values.slug! : '';
  const page = slug ? `/admin/review/records/${slug}` : '/admin/review';
  let changed = false;
  try {
    const result = await (await client()).archive.update({
      personId: values.personId ?? '',
      primaryName: values.primaryName ?? '',
      originalName: values.originalName ?? null,
      originalLang: values.originalLang ?? null,
      jyutping: values.jyutping ?? null,
      pinyin: values.pinyin ?? null,
      aliases: (values.aliases ?? '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .slice(0, 24),
      birthYear: values.birthYear ?? null,
      deathYear: values.deathYear ?? null,
      era: values.era ?? null,
      lifeStatus: values.lifeStatus === 'living' || values.lifeStatus === 'deceased' ? values.lifeStatus : 'unknown',
      // ADR 0099: the basis of a record that becomes a living person's.
      consentBy: values.consentBy === 'person' || values.consentBy === 'family' || values.consentBy === 'admin' ? values.consentBy : null,
      consentNote: values.consentNote ?? null,
      bio: values.bio ?? null,
      reason: values.reason ?? '',
      evidenceIds,
    });
    changed = result.changed;
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') signInAgain(page);
    const state = formStateFromFailure(error, values);
    return refused({ form: ARCHIVE_FORM, page, anchor: outcomeTarget(ARCHIVE_FORM, state, false) }, state);
  }
  redirect(doneAt(page, changed ? 'saved' : 'unchanged'));
}

/**
 * M10b: "Set in arbitration" (review.arbitrate; a moderator or an administrator, DEFAULT D19).
 * Success opens the dispute's case card, which the moderator now holds.
 */
export async function arbitrateAction(_previous: FormState, form: FormData): Promise<FormState> {
  const relationshipId = textValue(form, 'relationshipId', 40);
  const reason = textValue(form, 'reason', 4000);
  const page = UUID.test(relationshipId) ? `/admin/review/arbitrate/${relationshipId}` : '/admin/review';
  let caseId: string;
  try {
    const result = await (await client()).review.arbitrate({ relationshipId, reason, idempotencyKey: key(form) });
    caseId = result.caseId;
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') signInAgain(page);
    const state = formStateFromFailure(error, { relationshipId, reason });
    return refused({ form: ARBITRATE_FORM, page, anchor: outcomeTarget(ARBITRATE_FORM, state, true) }, state);
  }
  redirect(doneAt(casePage(caseId), 'arbitrated'));
}

/**
 * M14: "Remove photo" of the profile a case is about (photos.remove with the reason; a moderator,
 * an archivist or an administrator with the second factor). The removal is audited with the
 * reason; the photo's files are deleted. Success reloads the case card at its outcome note.
 */
export async function removePhotoAction(_previous: FormState, form: FormData): Promise<FormState> {
  const caseId = textValue(form, 'caseId', 40);
  const slug = textValue(form, 'slug', 120);
  const reason = textValue(form, 'reason', 4000);
  const page = casePage(caseId);
  try {
    await (await client()).photos.remove({ slug: SLUG.test(slug) ? slug : '', reason });
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') signInAgain(page);
    const state = formStateFromFailure(error, { caseId, slug, reason });
    return refused({ form: PHOTO_REMOVE_FORM, page, anchor: outcomeTarget(PHOTO_REMOVE_FORM, state, true) }, state);
  }
  redirect(doneAt(page, 'photo-removed'));
}

/**
 * M16: "Remove photo" of one photo in the gallery of the profile a case is about (gallery.remove
 * with the reason; staff with the second factor). Audited with the reason; the files are deleted.
 */
export async function removeGalleryPhotoAction(_previous: FormState, form: FormData): Promise<FormState> {
  const caseId = textValue(form, 'caseId', 40);
  const photoId = textValue(form, 'photoId', 40);
  const reason = textValue(form, 'reason', 4000);
  const page = casePage(caseId);
  try {
    await (await client()).gallery.remove({ photoId: UUID.test(photoId) ? photoId : '', reason });
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') signInAgain(page);
    const state = formStateFromFailure(error, { caseId, photoId, reason });
    return refused({ form: GALLERY_REMOVE_FORM, page, anchor: outcomeTarget(GALLERY_REMOVE_FORM, state, true) }, state);
  }
  redirect(doneAt(page, 'gallery-photo-removed'));
}

/**
 * M16: "Remove photo" of a school's logo or room photo, from the school's listing case
 * (schoolPhotos.remove with the reason; staff with the second factor). Audited with the reason.
 */
export async function removeSchoolPhotoAction(_previous: FormState, form: FormData): Promise<FormState> {
  const caseId = textValue(form, 'caseId', 40);
  const photoId = textValue(form, 'photoId', 40);
  const reason = textValue(form, 'reason', 4000);
  const page = casePage(caseId);
  try {
    await (await client()).schoolPhotos.remove({ photoId: UUID.test(photoId) ? photoId : '', reason });
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') signInAgain(page);
    const state = formStateFromFailure(error, { caseId, photoId, reason });
    return refused({ form: SCHOOL_PHOTO_REMOVE_FORM, page, anchor: outcomeTarget(SCHOOL_PHOTO_REMOVE_FORM, state, true) }, state);
  }
  redirect(doneAt(page, 'school-photo-removed'));
}

/**
 * Review 2026-11: "Take down" and "Restore" of a profile (moderation.takeDown, moderation.restore;
 * a moderator or an administrator with the second factor). From a report's case (`caseId`) the
 * result is recorded on the case and the case card reloads; from the record page (no case) the
 * record page does. Audited with the reason, which the owner reads.
 */
async function moderationAction(form: FormData, formName: string, run: (c: Awaited<ReturnType<typeof client>>, input: { personId: string; reason: string; caseId?: string }) => Promise<unknown>, done: string): Promise<FormState> {
  const caseId = textValue(form, 'caseId', 40);
  const personId = textValue(form, 'personId', 40);
  const slug = textValue(form, 'slug', 120);
  const reason = textValue(form, 'reason', 4000);
  const page = UUID.test(caseId) ? casePage(caseId) : SLUG.test(slug) ? `/admin/review/records/${slug}` : '/admin/review';
  try {
    await run(await client(), { personId: UUID.test(personId) ? personId : '', reason, ...(UUID.test(caseId) ? { caseId } : {}) });
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') signInAgain(page);
    const state = formStateFromFailure(error, { caseId, personId, slug, reason });
    return refused({ form: formName, page, anchor: outcomeTarget(formName, state, true) }, state);
  }
  redirect(doneAt(page, done));
}

export async function takeDownAction(_previous: FormState, form: FormData): Promise<FormState> {
  return moderationAction(form, TAKEDOWN_FORM, (c, input) => c.moderation.takeDown(input), 'taken-down');
}

export async function restoreAction(_previous: FormState, form: FormData): Promise<FormState> {
  return moderationAction(form, RESTORE_FORM, (c, input) => c.moderation.restore(input), 'restored');
}
