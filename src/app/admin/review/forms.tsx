'use client';
'use no memo';

// The forms of the review queue (milestone M10a, In scope 4 and 5): assign, the three decisions,
// the internal note and the archival edit. Each is one thin Server Action over one procedure
// (./actions.ts), with an idempotency key the page made for it (except the archival edit, which
// writes nothing when nothing changed). The button is aria-disabled while the action runs, so a
// double click sends one request. They work without JavaScript: the browser posts the form and a
// refusal comes back opened at the form's message (src/server/forms/flash.ts).

import { useActionState, useState } from 'react';

import { CheckboxField, FormMessage, SelectField, SubmitButton, TextField, useFocusOnError, useFormId } from '@/components/account/fields';
import { useAdminT } from '@/components/admin/i18n/client';
import type { AdminT } from '@/components/admin/i18n/translate';
import { NameText } from '@/components/account/person-names';
import { TextAreaField } from '@/components/account/textarea-field';
import { EvidenceUploader } from '@/components/evidence/uploader';
import { ChevronDownIcon } from '@/components/icons';
import { buttonVariants } from '@/components/ui/button-variants';
import { cx } from '@/lib/cx';
import { fieldId, type FormState, IDLE } from '@/lib/form-state';
import type { ArchiveRecordView } from '@/server/services/review';
import { discardEvidenceAction } from '../../dashboard/teachers/historical/actions';
import { addNoteAction, arbitrateAction, askTeacherAction, archiveUpdateAction, assignCaseAction, checkIdentityCodeAction, decideCaseAction, removeGalleryPhotoAction, removePhotoAction, removeSchoolPhotoAction, restoreAction, takeDownAction, triageIdentityAction } from './actions';
import type { LifeStatusChoiceText } from './life-status-choice';
import { ARBITRATE_FORM, ARCHIVE_FORM, askTeacherForm, assignForm, checkCodeForm, DECIDE_FORM, GALLERY_REMOVE_FORM, NOTE_FORM, PHOTO_REMOVE_FORM, RESTORE_FORM, SCHOOL_PHOTO_REMOVE_FORM, TAKEDOWN_FORM, triageForm } from './form-ids';
import { BIO_MARKS_HINT } from '@/lib/bio-hint';
import { pasteBio } from '@/lib/bio-paste-handler';

function Button({ pending, label, pendingLabel, variant = 'secondary' }: { pending: boolean; label: string; pendingLabel: string; variant?: 'secondary' | 'ink' | 'danger' | 'primary' }) {
  return (
    <button
      type="submit"
      aria-disabled={pending || undefined}
      onClick={(event) => {
        if (pending) event.preventDefault();
      }}
      // Full width on a phone, every decision button alike (M10a review, screens-10).
      className={cx(buttonVariants({ variant }), 'w-full sm:w-auto sm:min-w-40')}
    >
      {pending ? pendingLabel : label}
    </button>
  );
}

/**
 * "Assign to me", "Unassign", or an administrator's choice of reviewer. The form sends its `mode`,
 * so only "Unassign" ever unassigns; "Assign" with no reviewer chosen is refused with the field's
 * message (M10a review, screens-1).
 */
export function AssignForm({
  caseId,
  idempotencyKey,
  mode,
  reviewers = [],
  initial,
}: {
  caseId: string;
  idempotencyKey: string;
  /** `self`: assign to me; `none`: unassign; `choose`: an administrator picks a reviewer. */
  mode: { kind: 'self'; userId: string } | { kind: 'none' } | { kind: 'choose' };
  reviewers?: { id: string; label: string }[];
  initial?: FormState | null;
}) {
  const t = useAdminT();
  const [state, action, pending] = useActionState(assignCaseAction, initial ?? IDLE);
  const fixedId = assignForm(mode.kind);
  const generatedId = useFormId(fixedId);
  const formId = initial ? fixedId : generatedId;
  useFocusOnError(formId, state);
  const [assignee, setAssignee] = useState(initial?.values?.assigneeId ?? '');
  return (
    <form id={formId} action={action} noValidate aria-busy={pending || undefined} className="grid gap-2" data-testid={`assign-${mode.kind}`}>
      <FormMessage form={formId} state={state} single />
      <input type="hidden" name="caseId" value={caseId} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <input type="hidden" name="mode" value={mode.kind} />
      {mode.kind === 'self' ? <input type="hidden" name="assigneeId" value={mode.userId} /> : null}
      {mode.kind === 'choose' ? (
        <SelectField form={formId} name="assigneeId" label={t('Give the case to')} autoComplete="off" state={state} value={assignee} onValue={setAssignee}>
          {/* Not disabled: the select always sends a value, and an empty one is refused by name. */}
          <option value="">{t('Choose a reviewer')}</option>
          {reviewers.map((reviewer) => (
            <option key={reviewer.id} value={reviewer.id}>
              {reviewer.label}
            </option>
          ))}
        </SelectField>
      ) : null}
      <div>
        <Button
          pending={pending}
          label={mode.kind === 'self' ? t('Assign to me') : mode.kind === 'none' ? t('Unassign') : t('Assign')}
          pendingLabel={mode.kind === 'none' ? t('Unassigning…') : t('Assigning…')}
          variant={mode.kind === 'self' ? 'ink' : 'secondary'}
        />
      </div>
    </form>
  );
}

type Decision = 'verify' | 'reject' | 'needs_info';

/** The claim's words of each decision: what the form says when the page sends none (`text`). */
const decisionWords = (t: AdminT) =>
  ({
    verify: {
      label: t('Verify the claim'),
      pending: t('Verifying…'),
      reason: t('Note on the decision'),
      hint: t('Optional. Kept with the case for the reviewers; the claimant is told the claim was confirmed.'),
      optional: true,
      variant: 'primary',
    },
    reject: {
      label: t('Refuse the claim'),
      pending: t('Refusing…'),
      reason: t('Reason'),
      hint: t('Required. The claimant reads it on Your teachers. Neutral and specific: what the evidence does not show.'),
      optional: false,
      variant: 'danger',
    },
    needs_info: {
      label: t('Ask for more information'),
      pending: t('Sending…'),
      reason: t('Question for the claimant'),
      hint: t('Required. The claimant reads it on Your teachers and can add evidence to the claim.'),
      optional: false,
      variant: 'secondary',
    },
  }) as const satisfies Record<Decision, DecideText & { variant: 'primary' | 'danger' | 'secondary' }>;

/** ADR 0089: the box of an impersonation report's decision, in the page's language. */
export interface IdentityOptionText {
  name: 'suspend' | 'unsettled';
  label: string;
  hint: string;
}

/** One decision on a case: verify, refuse with a reason, or ask for more information. */
/** The words of a decision for the case's kind (M10b: review.get `decisions`); the claim's by default. */
export interface DecideText {
  label: string;
  pending: string;
  reason: string;
  hint: string;
  optional: boolean;
}

export function DecideForm({
  caseId,
  decision,
  idempotencyKey,
  initial,
  text: given,
  schoolVersion = null,
  organizationVersion = null,
  takeDownOption = false,
  lifeStatusChoice,
  identityOption,
}: {
  caseId: string;
  decision: Decision;
  idempotencyKey: string;
  initial?: FormState | null;
  text?: DecideText;
  /** M11: a school listing is decided from the version of the listing the card shows (school-review.ts). */
  schoolVersion?: string | null;
  /** M15: an organization's application is decided from the version the card shows (organization-review.ts). */
  organizationVersion?: string | null;
  /** Review 2026-11: an upheld report may also take the profile down (a box, never ticked in advance). */
  takeDownOption?: boolean;
  /**
   * Review 2026-11-14 (owner decision): the teacher's life status is "unknown", so the record is
   * treated as living and hidden. Verifying asks the plain question first (the evidence shows a
   * death, or it cannot be established); only the first publishes the record. The words come from
   * the server page (./life-status-choice.ts) so that they travel in the page, not in this bundle.
   */
  lifeStatusChoice?: LifeStatusChoiceText;
  /**
   * ADR 0089 (an impersonation report): on "Uphold", suspend the account that held the profile
   * (decision 5: the administrator chooses, the box is ticked in advance); on "Do not uphold",
   * "could not be settled" in place of "not upheld". The words come from the server page, so that
   * they travel in the page, not in the control panel's client dictionary of every /admin route.
   */
  identityOption?: IdentityOptionText;
}) {
  const t = useAdminT();
  const [state, action, pending] = useActionState(decideCaseAction, initial ?? IDLE);
  const generatedId = useFormId(`${DECIDE_FORM}-${decision}`);
  const formId = initial ? `${DECIDE_FORM}-${decision}` : generatedId;
  useFocusOnError(formId, state);
  const choosing = lifeStatusChoice !== undefined && decision === 'verify';
  const [deceased, setDeceased] = useState(state.values?.deceased ?? '');
  const establishing = choosing && deceased === 'established';
  const words = decisionWords(t)[decision];
  const text = { ...words, ...given, variant: words.variant };
  const reasonHint = establishing ? lifeStatusChoice!.reasonRequiredHint : choosing ? lifeStatusChoice!.reasonOptionalHint : text.hint;
  return (
    <details open={state.status === 'error' || undefined} className="group rounded-sm border border-border-strong" data-testid={`decide-${decision}`}>
      {/* The chevron turns when the form is open (M10a review, screens-10), as on every disclosure. */}
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-sm px-4 py-2 font-semibold hover:bg-surface-3 [&::-webkit-details-marker]:hidden">
        <span>{text.label}…</span>
        <ChevronDownIcon size={18} className="shrink-0 text-fg-muted transition-transform duration-(--duration-fast) group-open:rotate-180" />
      </summary>
      <form id={formId} action={action} noValidate aria-busy={pending || undefined} className="grid gap-3 px-4 pt-1 pb-4">
        <FormMessage form={formId} state={state} single />
        <input type="hidden" name="caseId" value={caseId} />
        <input type="hidden" name="decision" value={decision} />
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        {schoolVersion ? <input type="hidden" name="schoolVersion" value={schoolVersion} /> : null}
        {organizationVersion ? <input type="hidden" name="organizationVersion" value={organizationVersion} /> : null}
        {choosing ? <LifeStatusChoice form={formId} state={state} text={lifeStatusChoice!} onValue={setDeceased} /> : null}
        <TextAreaField form={formId} name="reason" label={text.reason} optional={establishing ? false : text.optional} maxLength={2000} hint={reasonHint} state={state} />
        {takeDownOption ? (
          <CheckboxField
            form={formId}
            name="takeDown"
            label={t('Also take the profile down from the public pages')}
            hint={t('Not ticked unless you choose it. The note above is then required and is sent to the owner as the reason (never name the reporter). You can put the profile back from the record page.')}
            state={state}
          />
        ) : null}
        {identityOption ? <CheckboxField form={formId} name={identityOption.name} defaultChecked={identityOption.name === 'suspend'} label={identityOption.label} hint={identityOption.hint} state={state} /> : null}
        <div>
          <Button pending={pending} label={text.label} pendingLabel={text.pending} variant={text.variant} />
        </div>
      </form>
    </details>
  );
}

/**
 * The plain choice a verify of a claim about a teacher with an unknown life status asks for
 * (review 2026-11-14). Both answers verify the claim when the evidence supports the training; only
 * the first makes the record public, because only that one establishes that the teacher has died.
 */
function LifeStatusChoice({ form, state, text, onValue }: { form: string; state: FormState; text: LifeStatusChoiceText; onValue: (value: string) => void }) {
  // Uncontrolled, like every field of these forms: React resets a form after its action, and a
  // controlled radio would come back unchecked while its state still said "chosen". What was sent
  // comes back in `state.values`, which is the default the reset returns to.
  const sent = state.values?.deceased;
  const error = state.status === 'error' ? state.fields?.deceased : undefined;
  const errorId = `${fieldId(form, 'deceased')}-error`;
  return (
    <fieldset aria-describedby={error ? errorId : undefined} className="grid gap-2" data-testid="life-status-choice">
      <legend className="mb-1 font-semibold">{text.legend}</legend>
      <p className="text-sm text-fg-muted">{text.intro}</p>
      {error ? (
        <p id={errorId} className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {text.options.map((option, index) => (
        <label
          key={option.value}
          className={cx(
            'grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-start gap-3 rounded-sm border border-border-strong bg-surface-1 p-3',
            'transition-colors duration-(--duration-fast) hover:border-fg-muted has-[:checked]:border-fg has-[:checked]:bg-surface-2',
            'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus',
            'forced-colors:has-[:checked]:border-2 forced-colors:has-[:checked]:p-[11px]',
          )}
        >
          <input
            type="radio"
            name="deceased"
            value={option.value}
            id={index === 0 ? fieldId(form, 'deceased') : undefined}
            defaultChecked={sent === option.value}
            onChange={() => onValue(option.value)}
            className={cx(
              'mt-0.5 grid size-5 shrink-0 cursor-pointer appearance-none place-content-center rounded-full border-[1.5px] border-fg bg-surface-1 focus-visible:outline-none',
              'before:size-2.5 before:scale-0 before:rounded-full before:bg-fg before:transition-transform before:duration-(--duration-fast) checked:before:scale-100',
              'forced-colors:appearance-auto forced-colors:before:hidden',
            )}
          />
          <span className="grid gap-0.5">
            <span className="font-semibold">{option.label}</span>
            <span className="text-sm text-fg-muted">{option.text}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** An internal note: for reviewers only, never shown to the parties. */
export function NoteForm({ caseId, idempotencyKey, initial }: { caseId: string; idempotencyKey: string; initial?: FormState | null }) {
  const t = useAdminT();
  const [state, action, pending] = useActionState(addNoteAction, initial ?? IDLE);
  const generatedId = useFormId(NOTE_FORM);
  const formId = initial ? NOTE_FORM : generatedId;
  useFocusOnError(formId, state);
  return (
    <form id={formId} action={action} noValidate aria-busy={pending || undefined} className="grid gap-3" data-testid="note-form">
      <FormMessage form={formId} state={state} single />
      <input type="hidden" name="caseId" value={caseId} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <TextAreaField form={formId} name="body" label={t('Internal note')} maxLength={2000} hint={t('Only reviewers read internal notes.')} state={state} />
      <div>
        <Button pending={pending} label={t('Add the note')} pendingLabel={t('Adding…')} />
      </div>
    </form>
  );
}

/**
 * Role replay 2026-11-25 (P3-8, ADR 0067): "Ask <teacher> to confirm" (review.askTeacher). The
 * teacher's name keeps its own language inside the translated words.
 */
export function AskTeacherForm({ caseId, relationshipId, teacher, initial }: { caseId: string; relationshipId: string; teacher: { value: string; lang: string }; initial?: FormState | null }) {
  const t = useAdminT();
  const [state, action, pending] = useActionState(askTeacherAction, initial ?? IDLE);
  const generatedId = useFormId(askTeacherForm(relationshipId));
  const formId = initial ? askTeacherForm(relationshipId) : generatedId;
  useFocusOnError(formId, state);
  const [before, after] = t('Ask {name} to confirm', { name: '\u0000' }).split('\u0000');
  return (
    <form id={formId} action={action} noValidate aria-busy={pending || undefined} className="grid gap-2" data-testid="ask-teacher-form">
      <FormMessage form={formId} state={state} single />
      <input type="hidden" name="caseId" value={caseId} />
      <input type="hidden" name="relationshipId" value={relationshipId} />
      <div>
        <button
          type="submit"
          aria-disabled={pending || undefined}
          onClick={(event) => {
            if (pending) event.preventDefault();
          }}
          className={cx(buttonVariants({ variant: 'secondary' }), 'w-full sm:w-auto sm:min-w-40')}
        >
          {pending ? (
            t('Asking…')
          ) : (
            <span>
              {before}
              <NameText name={teacher} />
              {after}
            </span>
          )}
        </button>
      </div>
    </form>
  );
}

/**
 * M10b (DEFAULT D19): "Set in arbitration" of a verified relationship, with the reason both people
 * read (a moderator or an administrator; review.arbitrate).
 */
export function ArbitrateForm({ relationshipId, idempotencyKey, initial }: { relationshipId: string; idempotencyKey: string; initial?: FormState | null }) {
  const t = useAdminT();
  const [state, action, pending] = useActionState(arbitrateAction, initial ?? IDLE);
  const generatedId = useFormId(ARBITRATE_FORM);
  const formId = initial ? ARBITRATE_FORM : generatedId;
  useFocusOnError(formId, state);
  return (
    <form id={formId} action={action} noValidate aria-busy={pending || undefined} className="grid gap-3" data-testid="arbitrate-form">
      <FormMessage form={formId} state={state} single />
      <input type="hidden" name="relationshipId" value={relationshipId} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <TextAreaField
        form={formId}
        name="reason"
        label={t('Reason')}
        maxLength={2000}
        hint={t('Required. Both people read it in their notification, their e-mail and on their case page. Say what is disputed and what evidence would settle it.')}
        state={state}
      />
      <div>
        <Button pending={pending} label={t('Set in arbitration')} pendingLabel={t('Setting…')} variant="danger" />
      </div>
    </form>
  );
}

/**
 * M14: "Remove photo" of the profile a case is about, with the reason kept in the audit log
 * (photos.remove; staff with the second factor). The owner can add a new photo afterwards.
 */
export function RemovePhotoForm({ caseId, slug, initial }: { caseId: string; slug: string; initial?: FormState | null }) {
  const t = useAdminT();
  const [state, action, pending] = useActionState(removePhotoAction, initial ?? IDLE);
  const generatedId = useFormId(PHOTO_REMOVE_FORM);
  const formId = initial ? PHOTO_REMOVE_FORM : generatedId;
  useFocusOnError(formId, state);
  return (
    <form id={formId} action={action} noValidate aria-busy={pending || undefined} className="grid gap-3" data-testid="photo-remove-form">
      <FormMessage form={formId} state={state} single />
      <input type="hidden" name="caseId" value={caseId} />
      <input type="hidden" name="slug" value={slug} />
      <TextAreaField
        form={formId}
        name="reason"
        label={t('Reason for removing the photo')}
        maxLength={1000}
        hint={t("Required. Kept in the audit log. The photo's files are deleted; the person can add another photo.")}
        state={state}
      />
      <div>
        <Button pending={pending} label={t('Remove photo')} pendingLabel={t('Removing…')} variant="danger" />
      </div>
    </form>
  );
}

/**
 * M16: "Remove photo" of one photo of a gallery (a reported profile's: gallery.remove) or of a
 * school (its listing case: schoolPhotos.remove), with the reason kept in the audit log.
 */
export function RemoveGalleryPhotoForm({
  caseId,
  photoId,
  kind,
  initial,
}: {
  caseId: string;
  photoId: string;
  kind: 'person' | 'school';
  initial?: FormState | null;
}) {
  const t = useAdminT();
  const [state, action, pending] = useActionState(kind === 'person' ? removeGalleryPhotoAction : removeSchoolPhotoAction, initial ?? IDLE);
  const fixed = kind === 'person' ? GALLERY_REMOVE_FORM : SCHOOL_PHOTO_REMOVE_FORM;
  const generatedId = useFormId(fixed);
  const formId = initial ? fixed : generatedId;
  useFocusOnError(formId, state);
  return (
    <form id={formId} action={action} noValidate aria-busy={pending || undefined} className="grid gap-3" data-testid="gallery-remove-form">
      <FormMessage form={formId} state={state} single />
      <input type="hidden" name="caseId" value={caseId} />
      <input type="hidden" name="photoId" value={photoId} />
      <TextAreaField
        form={formId}
        name="reason"
        label={t('Reason for removing this photo')}
        maxLength={1000}
        hint={t("Required. Kept in the audit log. The photo's files are deleted.")}
        state={state}
      />
      <div>
        <Button pending={pending} label={t('Remove photo')} pendingLabel={t('Removing…')} variant="danger" />
      </div>
    </form>
  );
}

/** The archival edit of a record kept by the platform or unclaimed (an archivist or an administrator). */
export function ArchiveForm({ record, initial, admin = false }: { record: ArchiveRecordView; initial?: FormState | null; admin?: boolean }) {
  const t = useAdminT();
  const [state, action, pending] = useActionState(archiveUpdateAction, initial ?? IDLE);
  const generatedId = useFormId(ARCHIVE_FORM);
  const formId = initial ? ARCHIVE_FORM : generatedId;
  useFocusOnError(formId, state);
  const start = initial?.values;
  const [selects, setSelects] = useState({ lifeStatus: start?.lifeStatus ?? record.lifeStatus, originalLang: start?.originalLang ?? record.original?.lang ?? '' });
  const labels = {
    primaryName: t('Name in Latin letters'),
    originalName: t('Name in its own script'),
    originalLang: t('Script'),
    jyutping: 'Jyutping',
    pinyin: t('Pinyin'),
    aliases: t('Other spellings'),
    birthYear: t('Year of birth'),
    deathYear: t('Year of death'),
    era: t('Era'),
    lifeStatus: t('Life status'),
    consentBy: t('Who agreed'),
    consentNote: t('How the consent was given'),
    bio: t('Biography'),
    reason: t('Reason'),
    evidenceIds: t('Evidence'),
  };
  const historical = record.kind === 'historical';
  return (
    <form id={formId} data-keep={ARCHIVE_FORM} action={action} noValidate aria-busy={pending || undefined} className="grid gap-6" data-testid="archive-form">
      <FormMessage form={formId} state={state} labels={labels} />
      <input type="hidden" name="personId" value={record.id} />
      <input type="hidden" name="slug" value={record.slug} />
      <TextField form={formId} name="primaryName" label={labels.primaryName} autoComplete="off" maxLength={120} defaultValue={record.primaryName} state={state} className="max-w-[34rem]" />
      <div className="grid gap-3 sm:max-w-[34rem]">
        <TextField form={formId} name="originalName" label={labels.originalName} optional autoComplete="off" maxLength={120} defaultValue={record.original?.value} state={state} />
        <SelectField
          form={formId}
          name="originalLang"
          label={t('Script of that name')}
          optional
          autoComplete="off"
          state={state}
          value={selects.originalLang}
          onValue={(value) => setSelects((current) => ({ ...current, originalLang: value }))}
        >
          <option value="">{t('Choose a script')}</option>
          {record.scripts.map((script) => (
            <option key={script.lang} value={script.lang}>
              {script.label}
            </option>
          ))}
        </SelectField>
      </div>
      {/* Walkthrough 2026-12-11 (ADR 0093): everything the create form takes is corrected here too. */}
      <div className="grid gap-3 sm:max-w-[34rem] sm:grid-cols-2">
        <TextField form={formId} name="jyutping" label={labels.jyutping} optional autoComplete="off" spellCheck={false} autoCapitalize="none" maxLength={120} defaultValue={record.jyutping ?? undefined} hint={t('For example: sou1 zuk1 cing4')} state={state} />
        <TextField form={formId} name="pinyin" label={labels.pinyin} optional autoComplete="off" spellCheck={false} autoCapitalize="none" maxLength={120} defaultValue={record.pinyin ?? undefined} state={state} />
      </div>
      <TextAreaField
        form={formId}
        name="aliases"
        label={labels.aliases}
        optional
        rows={2}
        maxLength={800}
        defaultValue={record.aliases.join('\n') || undefined}
        hint={t('Other Latin spellings, one on each line. The search finds the record by each.')}
        state={state}
        className="max-w-[34rem]"
      />
      {historical ? (
        <div className="grid gap-3 sm:max-w-[34rem] sm:grid-cols-2">
          <TextField form={formId} name="birthYear" label={labels.birthYear} optional autoComplete="off" inputMode="numeric" maxLength={4} defaultValue={record.birthYear?.toString()} state={state} />
          <TextField form={formId} name="deathYear" label={labels.deathYear} optional autoComplete="off" inputMode="numeric" maxLength={4} defaultValue={record.deathYear?.toString()} state={state} />
        </div>
      ) : null}
      <SelectField
        form={formId}
        name="lifeStatus"
        label={labels.lifeStatus}
        autoComplete="off"
        hint={
          selects.lifeStatus === 'unknown'
            ? t('Stays hidden while it is not known. For “Deceased”, give a year that shows the death or attach a file.')
            : undefined
        }
        state={state}
        className="max-w-[34rem]"
        value={selects.lifeStatus}
        onValue={(value) => setSelects((current) => ({ ...current, lifeStatus: value as typeof current.lifeStatus }))}
      >
        <option value="unknown">{t('Not known whether alive (stays hidden)')}</option>
        <option value="deceased">{t('Deceased')}</option>
        {/* Owner decision 2026-12-21 (ADR 0099): any record the archive keeps can become a living
            person's, with the basis below; the person can then claim it. */}
        <option value="living">{t('Living')}</option>
      </SelectField>
      {selects.lifeStatus === 'living' && record.lifeStatus !== 'living' && !record.livingConsent ? (
        <fieldset className="grid gap-3 sm:max-w-[34rem]" data-testid="archive-living-basis">
          <legend className="mb-1 text-ui font-semibold">{t('Basis for a living person')}</legend>
          <SelectField form={formId} name="consentBy" label={labels.consentBy} autoComplete="off" state={state} defaultValue={start?.consentBy ?? ''}>
            <option value="">{t('Choose who agreed')}</option>
            <option value="person">{t('The person')}</option>
            <option value="family">{t('Their family')}</option>
            {admin ? <option value="admin">{t('Nobody: an administrator decided')}</option> : null}
          </SelectField>
          <TextAreaField
            form={formId}
            name="consentNote"
            label={labels.consentNote}
            rows={2}
            maxLength={500}
            defaultValue={start?.consentNote}
            hint={t('When and how they agreed to be listed (in person, by phone, in writing), or why an administrator decided. Staff only. They can claim the record later.')}
            state={state}
          />
          <p className="text-ui text-fg-muted">{t('The years and the era are removed: a living person’s record keeps neither.')}</p>
        </fieldset>
      ) : null}
      {record.lifeStatus === 'unknown' && record.yearsShowDeath ? (
        <p className="max-w-[60ch] rounded-sm bg-surface-2 px-4 py-3 text-ui" data-testid="years-show-death">
          {t('The years show that the person has died: choose “Deceased” and write the reason; no file is needed.')}
        </p>
      ) : null}
      {historical ? (
        <TextField form={formId} name="era" label={labels.era} optional autoComplete="off" maxLength={60} defaultValue={record.era ?? undefined} hint={t('In English, shown after the years: "active 1850s to 1880s".')} state={state} className="max-w-[34rem]" />
      ) : null}
      <TextAreaField form={formId} name="bio" label={t('Biography (English)')} hint={t(BIO_MARKS_HINT)} onPaste={pasteBio} optional maxLength={20000} rows={10} lang="en" defaultValue={record.bio ?? undefined} state={state} className="max-w-[40rem]" />
      <EvidenceUploader
        label={t('Link evidence')}
        hint={t('Optional. JPEG, PNG, WebP or PDF, up to 20 MB each. Linked files stay with the record.')}
        discard={discardEvidenceAction}
        // The error summary's link and the focus after a refusal find the field by this id (screens-3).
        inputId={fieldId(formId, 'evidenceIds')}
        error={state.status === 'error' ? state.fields?.evidenceIds : undefined}
      />
      <TextAreaField
        form={formId}
        name="reason"
        label={labels.reason}
        maxLength={2000}
        hint={t('Required. Why the record changes and on what basis; kept in the audit log with your name and role.')}
        state={state}
        className="max-w-[40rem]"
      />
      <div>
        <SubmitButton pending={pending} pendingLabel={t('Saving…')}>
          {t('Save the record')}
        </SubmitButton>
      </div>
    </form>
  );
}

/**
 * Review 2026-11: "Take down" (the record leaves every public page, with a reason the owner reads)
 * and "Restore" (it goes back), for a moderator or an administrator. From a case, `caseId` records
 * the change on it.
 */
export function TakeDownForm({
  personId,
  slug,
  caseId,
  held,
  initial,
}: {
  personId: string;
  slug: string;
  caseId?: string;
  held: boolean;
  initial?: FormState | null;
}) {
  const fixed = held ? RESTORE_FORM : TAKEDOWN_FORM;
  const t = useAdminT();
  const [state, action, pending] = useActionState(held ? restoreAction : takeDownAction, initial ?? IDLE);
  const generatedId = useFormId(fixed);
  const formId = initial ? fixed : generatedId;
  useFocusOnError(formId, state);
  return (
    <form id={formId} action={action} noValidate aria-busy={pending || undefined} className="grid gap-3" data-testid={held ? 'restore-form' : 'takedown-form'}>
      <FormMessage form={formId} state={state} single />
      <input type="hidden" name="personId" value={personId} />
      <input type="hidden" name="slug" value={slug} />
      {caseId ? <input type="hidden" name="caseId" value={caseId} /> : null}
      <TextAreaField
        form={formId}
        name="reason"
        label={held ? t('Reason for putting the record back') : t('Reason for taking the record down')}
        maxLength={500}
        hint={
          held
            ? t('Required. Kept in the audit log. The owner is told the record is back, and it returns to what the owner chose.')
            : t('Required. Kept in the audit log and sent to the owner, if the record has one. Write it for the owner to read, and never name a reporter. The record can be put back at any time.')
        }
        state={state}
      />
      <div>
        <Button pending={pending} label={held ? t('Restore record') : t('Take record down')} pendingLabel={held ? t('Restoring…') : t('Taking down…')} variant={held ? 'secondary' : 'danger'} />
      </div>
    </form>
  );
}

/**
 * ADR 0089 (decision 1): the moderators' first check of an impersonation report. "Hold the
 * profile" when the report is credible (its account is told what is claimed, never who reported);
 * "Close the report" when it is not, with the reason the reporter reads.
 */
/** ADR 0089: the words of a first-check form, translated by the server page (see IdentityOptionText). */
export interface TriageText {
  label: string;
  reason: string;
  hint: string;
}

export function TriageForm({ caseId, outcome, idempotencyKey, text, initial }: { caseId: string; outcome: 'hold' | 'close'; idempotencyKey: string; text: TriageText; initial?: FormState | null }) {
  const t = useAdminT();
  const [state, action, pending] = useActionState(triageIdentityAction, initial ?? IDLE);
  const generatedId = useFormId(triageForm(outcome));
  const formId = initial ? triageForm(outcome) : generatedId;
  useFocusOnError(formId, state);
  const hold = outcome === 'hold';
  return (
    <details open={state.status === 'error' || undefined} className="group rounded-sm border border-border-strong" data-testid={`triage-${outcome}`}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-sm px-4 py-2 font-semibold hover:bg-surface-3 [&::-webkit-details-marker]:hidden">
        <span>{text.label}…</span>
        <ChevronDownIcon size={18} className="shrink-0 text-fg-muted transition-transform duration-(--duration-fast) group-open:rotate-180" />
      </summary>
      <form id={formId} action={action} noValidate aria-busy={pending || undefined} className="grid gap-3 px-4 pt-1 pb-4">
        <FormMessage form={formId} state={state} single />
        <input type="hidden" name="caseId" value={caseId} />
        <input type="hidden" name="outcome" value={outcome} />
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        <TextAreaField form={formId} name="reason" label={text.reason} optional={hold} maxLength={2000} hint={text.hint} state={state} />
        <div>
          <Button pending={pending} label={text.label} pendingLabel={t('Saving…')} variant={hold ? 'ink' : 'danger'} />
        </div>
      </form>
    </details>
  );
}

/** ADR 0089: "I saw the code on the page" of a code a side posted on its school's page (an administrator). */
export function CheckCodeForm({ caseId, codeId, label, initial }: { caseId: string; codeId: string; label: string; initial?: FormState | null }) {
  const t = useAdminT();
  const [state, action, pending] = useActionState(checkIdentityCodeAction, initial ?? IDLE);
  const generatedId = useFormId(checkCodeForm(codeId));
  const formId = initial ? checkCodeForm(codeId) : generatedId;
  useFocusOnError(formId, state);
  return (
    <form id={formId} action={action} noValidate aria-busy={pending || undefined} className="grid gap-2" data-testid="check-code-form">
      <FormMessage form={formId} state={state} single />
      <input type="hidden" name="caseId" value={caseId} />
      <input type="hidden" name="codeId" value={codeId} />
      <div>
        <Button pending={pending} label={label} pendingLabel={t('Saving…')} />
      </div>
    </form>
  );
}
