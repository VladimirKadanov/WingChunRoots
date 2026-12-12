'use client';
'use no memo';

// The forms of the archive editor (milestone M26, docs/adr/0034-archive-editor.md): a new lineage, a
// lineage's name, description and root, a new historical record, a new link and ending a link. Each
// posts to one thin Server Action over one procedure (./actions.ts) and works without JavaScript (the
// browser posts the form and a refusal comes back opened at the form's message:
// src/server/forms/flash.ts). The button is aria-disabled while the action runs, so a double click
// sends one request; a link also carries an idempotency key the page made for it.

import { useActionState } from 'react';

import { useAdminT } from '@/components/admin/i18n/client';
import type { AdminT } from '@/components/admin/i18n/translate';
import { CheckboxField, FormMessage, SelectField, SubmitButton, TextField, useFocusOnError, useFormId } from '@/components/account/fields';
import { TextAreaField } from '@/components/account/textarea-field';
import { EvidenceUploader } from '@/components/evidence/uploader';
import { ArchivePick, type ArchivePickWords } from '@/components/admin/archive-pick';
import { fieldId, type FormState, IDLE } from '@/lib/form-state';
import { discardEvidenceAction } from '../../dashboard/teachers/historical/actions';
import { addLinkAction, createLineageAction, createRecordAction, endLinkAction, updateLineageAction } from './actions';
import { LINEAGE_CREATE_FORM, LINEAGE_EDIT_FORM, LINK_ADD_FORM, LINK_END_FORM, RECORD_CREATE_FORM } from './form-ids';
import { BIO_MARKS_HINT } from '@/lib/bio-hint';

const lineageLabels = (t: AdminT) => ({ name: t('Name of the lineage'), description: t('Description'), rootSlug: t('Root record'), reason: t('Reason') });
const recordLabels = (t: AdminT) => ({
  primaryName: t('Name in Latin letters'),
  originalName: t('Name in its own script'),
  originalLang: t('Script of that name'),
  jyutping: 'Jyutping',
  pinyin: t('Pinyin'),
  aliases: t('Other spellings'),
  lifeStatus: t('Life status'),
  birthYear: t('Year of birth'),
  deathYear: t('Year of death'),
  era: t('Era'),
  bio: t('Biography (English)'),
  reason: t('Reason'),
  evidenceIds: t('Evidence'),
  showPublicly: t('Show this record on the public pages now'),
  allowDuplicate: t('This is another person with the same name'),
});
const linkLabels = (t: AdminT) => ({
  lineageId: t('Lineage'),
  teacherSlug: t('Teacher'),
  studentSlug: t('Student'),
  fromYear: t('From (year)'),
  toYear: t('To (year)'),
  source: t('Source'),
  certainty: t('How sure the record is'),
  publicSource: t('Public source line'),
  createMissing: t('Create the record when a name is not in the archive yet'),
  evidenceIds: t('Evidence'),
});
const reasonHint = (t: AdminT) => t('Required. Why, and on what basis; kept in the audit log with your name and role.');

function LineageFields({ formId, state, start }: { formId: string; state: FormState; start?: { name: string; description: string | null; rootSlug: string | null } }) {
  const t = useAdminT();
  const labels = lineageLabels(t);
  return (
    <>
      <TextField form={formId} name="name" label={labels.name} autoComplete="off" maxLength={120} defaultValue={start?.name} hint={t('In Latin letters, as the explorer shows it.')} state={state} className="max-w-[34rem]" />
      <TextAreaField form={formId} name="description" label={labels.description} optional maxLength={2000} rows={3} lang="en" defaultValue={start?.description ?? undefined} state={state} className="max-w-[40rem]" />
      <TextField
        form={formId}
        name="rootSlug"
        label={labels.rootSlug}
        optional
        autoComplete="off"
        autoCapitalize="none"
        translate="no"
        maxLength={200}
        defaultValue={start?.rootSlug ?? undefined}
        hint={t('Optional. The name or the address of the record at the root. Left empty, the earliest teacher of the first link you add becomes the root.')}
        state={state}
        className="max-w-[34rem]"
      />
      <TextAreaField form={formId} name="reason" label={labels.reason} maxLength={2000} rows={3} hint={reasonHint(t)} state={state} className="max-w-[40rem]" />
    </>
  );
}

/** A new lineage: shown in the explorer once its root and one of its links are public. */
export function CreateLineageForm({ initial }: { initial?: FormState | null }) {
  const t = useAdminT();
  const [state, action, pending] = useActionState(createLineageAction, initial ?? IDLE);
  const generatedId = useFormId(LINEAGE_CREATE_FORM);
  const formId = initial ? LINEAGE_CREATE_FORM : generatedId;
  useFocusOnError(formId, state);
  return (
    <form id={formId} action={action} noValidate aria-busy={pending || undefined} className="grid gap-5" data-testid="lineage-create-form">
      <FormMessage form={formId} state={state} labels={lineageLabels(t)} />
      <LineageFields formId={formId} state={state} />
      <div>
        <SubmitButton pending={pending} pendingLabel={t('Creating…')}>
          {t('Create the lineage')}
        </SubmitButton>
      </div>
    </form>
  );
}

/** A lineage's name, description and root. */
export function EditLineageForm({
  lineage,
  initial,
}: {
  lineage: { id: string; slug: string; name: string; description: string | null; rootSlug: string | null; featuredOnHome?: boolean; commonRoots?: boolean };
  initial?: FormState | null;
}) {
  const t = useAdminT();
  const [state, action, pending] = useActionState(updateLineageAction, initial ?? IDLE);
  const generatedId = useFormId(LINEAGE_EDIT_FORM);
  const formId = initial ? LINEAGE_EDIT_FORM : generatedId;
  useFocusOnError(formId, state);
  return (
    <form id={formId} action={action} noValidate aria-busy={pending || undefined} className="grid gap-5" data-testid="lineage-edit-form">
      <FormMessage form={formId} state={state} labels={lineageLabels(t)} />
      <input type="hidden" name="lineageId" value={lineage.id} />
      <input type="hidden" name="slug" value={lineage.slug} />
      <LineageFields formId={formId} state={state} start={lineage} />
      {/* Journey review 2026-11-26 (P1-4, ADR 0078): the lineage the home page draws. */}
      <input type="hidden" name="featuredOnHomeShown" value="1" />
      <CheckboxField
        form={formId}
        name="featuredOnHome"
        label={t('Show this lineage on the home page')}
        hint={t('One lineage at a time: choosing this one takes the place of any other. With none chosen, the home page shows a different public lineage each day.')}
        state={state}
        defaultChecked={lineage.featuredOnHome ?? false}
      />
      {/* Journey review P2-10 (ADR 0086): the shared teachers before the branches split. */}
      <input type="hidden" name="commonRootsShown" value="1" />
      <CheckboxField
        form={formId}
        name="commonRoots"
        label={t('This lineage holds the common roots')}
        hint={t('The teachers every branch shares, before the branches split, kept once here. A link kept here is not recorded again in another lineage. One lineage at a time.')}
        state={state}
        defaultChecked={lineage.commonRoots ?? false}
      />
      <div>
        <SubmitButton pending={pending} pendingLabel={t('Saving…')} variant="secondary">
          {t('Save the lineage')}
        </SubmitButton>
      </div>
    </form>
  );
}

/** A new historical record kept by the platform: private until one of its links is verified. */
export function CreateRecordForm({
  scripts,
  back,
  backTeacher,
  backStudent,
  name,
  initial,
}: {
  scripts: { lang: string; label: string }[];
  back?: string;
  /** The teacher or the student already chosen on the lineage page the form was opened from. */
  backTeacher?: string;
  backStudent?: string;
  name?: string;
  initial?: FormState | null;
}) {
  const t = useAdminT();
  const labels = recordLabels(t);
  const [state, action, pending] = useActionState(createRecordAction, initial ?? IDLE);
  const generatedId = useFormId(RECORD_CREATE_FORM);
  const formId = initial ? RECORD_CREATE_FORM : generatedId;
  useFocusOnError(formId, state);
  return (
    <form id={formId} action={action} noValidate aria-busy={pending || undefined} className="grid gap-5" data-testid="record-create-form">
      <FormMessage form={formId} state={state} labels={labels} />
      {back ? <input type="hidden" name="back" value={back} /> : null}
      {backTeacher ? <input type="hidden" name="backTeacher" value={backTeacher} /> : null}
      {backStudent ? <input type="hidden" name="backStudent" value={backStudent} /> : null}
      <TextField form={formId} name="primaryName" label={labels.primaryName} autoComplete="off" maxLength={120} defaultValue={name} hint={t("The everyday spelling, shown as the person's name.")} state={state} className="max-w-[34rem]" />
      {/* Walkthrough 2026-12-11 (ADR 0093): offered once the service found a record with this name. */}
      {state.status === 'error' && (state.fields?.allowDuplicate || state.values?.allowDuplicate === 'on') ? (
        <CheckboxField form={formId} name="allowDuplicate" label={labels.allowDuplicate} hint={t('Two records of one person have to be merged later.')} state={state} />
      ) : null}
      <div className="grid gap-3 sm:max-w-[34rem]">
        <TextField form={formId} name="originalName" label={labels.originalName} optional autoComplete="off" maxLength={120} state={state} />
        <SelectField form={formId} name="originalLang" label={labels.originalLang} optional autoComplete="off" state={state} defaultValue="">
          <option value="">{t('Choose a script')}</option>
          {scripts.map((script) => (
            <option key={script.lang} value={script.lang}>
              {script.label}
            </option>
          ))}
        </SelectField>
      </div>
      <div className="grid gap-3 sm:max-w-[34rem] sm:grid-cols-2">
        <TextField form={formId} name="jyutping" label={labels.jyutping} optional autoComplete="off" spellCheck={false} autoCapitalize="none" maxLength={120} hint={t('For example: sou1 zuk1 cing4')} state={state} />
        <TextField form={formId} name="pinyin" label={labels.pinyin} optional autoComplete="off" spellCheck={false} autoCapitalize="none" maxLength={120} state={state} />
      </div>
      {/* Walkthrough 2026-12-11 (ADR 0093): other Latin spellings; the search finds the record by each. */}
      <TextAreaField
        form={formId}
        name="aliases"
        label={labels.aliases}
        optional
        rows={2}
        maxLength={800}
        hint={t('Other Latin spellings, one on each line. The search finds the record by each.')}
        state={state}
        className="max-w-[34rem]"
      />
      <div className="grid gap-3 sm:max-w-[34rem] sm:grid-cols-2">
        <TextField form={formId} name="birthYear" label={labels.birthYear} optional autoComplete="off" inputMode="numeric" maxLength={4} state={state} />
        <TextField form={formId} name="deathYear" label={labels.deathYear} optional autoComplete="off" inputMode="numeric" maxLength={4} state={state} />
      </div>
      <SelectField
        form={formId}
        name="lifeStatus"
        label={labels.lifeStatus}
        autoComplete="off"
        hint={t('Only a “Deceased” record can be shown. “Not known whether alive” stays hidden until a death is recorded.')}
        state={state}
        defaultValue="deceased"
        className="max-w-[34rem]"
      >
        <option value="deceased">{t('Deceased')}</option>
        <option value="unknown">{t('Not known whether alive (stays hidden)')}</option>
      </SelectField>
      {/* Journey review 2026-11-26 (P1-3, ADR 0077): the era the public pages show. */}
      <TextField form={formId} name="era" label={labels.era} optional autoComplete="off" maxLength={60} hint={t('In English, shown after the years: "active 1850s to 1880s".')} state={state} className="max-w-[34rem]" />
      <TextAreaField form={formId} name="bio" label={labels.bio} hint={t(BIO_MARKS_HINT)} optional maxLength={20000} rows={8} lang="en" state={state} className="max-w-[40rem]" />
      {/* Owner feedback 2026-12-11 (ADR 0092): public at once, before its links. */}
      <CheckboxField
        form={formId}
        name="showPublicly"
        label={t('Show this record on the public pages now')}
        hint={t('Only for a person who has died. Unticked, it stays hidden until shown from its page or linked.')}
        state={state}
        defaultChecked={initial?.values ? initial.values.showPublicly === 'on' : true}
      />
      <EvidenceUploader
        label={t('Evidence')}
        hint={t('Optional. JPEG, PNG, WebP or PDF, up to 20 MB each. Linked files stay with the record; staff only.')}
        discard={discardEvidenceAction}
        inputId={fieldId(formId, 'evidenceIds')}
        error={state.status === 'error' ? state.fields?.evidenceIds : undefined}
      />
      <TextAreaField form={formId} name="reason" label={labels.reason} optional maxLength={2000} rows={3} hint={t('Where the record comes from; kept in the audit log.')} state={state} className="max-w-[40rem]" />
      <div>
        <SubmitButton pending={pending} pendingLabel={t('Creating…')}>
          {t('Create the record')}
        </SubmitButton>
      </div>
    </form>
  );
}

/** A verified link teacher → student in this lineage, on a source. */
export function AddLinkForm({
  lineage,
  teacherSlug,
  studentSlug,
  idempotencyKey,
  initial,
  person,
  pick,
  part,
}: {
  /** ADR 0095: the label and hint of "Part taught", in words from the server page (the page's JS stays small). */
  part: { label: string; hint: string };
  /** The words of "Find by name" for each field, from the server page (archivePickWords). */
  pick: { teacher: ArchivePickWords; student: ArchivePickWords };
  lineage: { id: string; slug: string };
  teacherSlug?: string;
  studentSlug?: string;
  idempotencyKey: string;
  initial?: FormState | null;
  /** The person open in the outline's panel, to come back to. */
  person?: string;
}) {
  const t = useAdminT();
  const labels = linkLabels(t);
  const [state, action, pending] = useActionState(addLinkAction, initial ?? IDLE);
  const generatedId = useFormId(LINK_ADD_FORM);
  const formId = initial ? LINK_ADD_FORM : generatedId;
  useFocusOnError(formId, state);
  const slugField = { autoComplete: 'off', spellCheck: false, autoCapitalize: 'none', translate: 'no' as const, maxLength: 200 };
  return (
    <form id={formId} action={action} noValidate aria-busy={pending || undefined} className="grid gap-5" data-testid="link-add-form">
      <FormMessage form={formId} state={state} labels={{ ...labels, taughtPart: part.label }} />
      <input type="hidden" name="lineageId" value={lineage.id} />
      <input type="hidden" name="slug" value={lineage.slug} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      {person ? <input type="hidden" name="person" value={person} /> : null}
      <div className="grid gap-3 sm:max-w-[40rem] sm:grid-cols-2">
        <div className="grid content-start gap-2">
          <TextField form={formId} name="teacherSlug" label={labels.teacherSlug} {...slugField} defaultValue={teacherSlug} hint={t("The teacher's name in any spelling, or the record's address.")} state={state} />
          <ArchivePick inputId={fieldId(formId, 'teacherSlug')} words={pick.teacher} />
        </div>
        <div className="grid content-start gap-2">
          <TextField form={formId} name="studentSlug" label={labels.studentSlug} {...slugField} defaultValue={studentSlug} hint={t("The student's name in any spelling, or the record's address.")} state={state} />
          <ArchivePick inputId={fieldId(formId, 'studentSlug')} words={pick.student} />
        </div>
      </div>
      {/* ADR 0095: a part only (the long pole) is kept apart from the lineage, so it may go either way. */}
      <TextField
        form={formId}
        name="taughtPart"
        label={part.label}
        optional
        autoComplete="off"
        maxLength={80}
        hint={part.hint}
        state={state}
        className="max-w-[34rem]"
      />
      <div className="grid gap-3 sm:max-w-[34rem] sm:grid-cols-2">
        <TextField form={formId} name="fromYear" label={labels.fromYear} optional autoComplete="off" inputMode="numeric" maxLength={4} state={state} />
        <TextField form={formId} name="toYear" label={labels.toYear} optional autoComplete="off" inputMode="numeric" maxLength={4} state={state} />
      </div>
      <p className="max-w-[60ch] text-sm text-fg-muted">{t('Leave both years empty when the dates of the training are not known.')}</p>
      <TextAreaField
        form={formId}
        name="source"
        label={labels.source}
        maxLength={2000}
        rows={3}
        hint={t('Required. Where this training is recorded: a book and its page, an interview, a certificate. Staff see it; the public pages do not.')}
        state={state}
        className="max-w-[40rem]"
      />
      <CertaintyFields formId={formId} state={state} t={t} labels={labels} />
      {/* Walkthrough 2026-12-11 (ADR 0093): a name that has no record yet gets one in the same step. */}
      <CheckboxField
        form={formId}
        name="createMissing"
        label={labels.createMissing}
        hint={t('For a new name in Latin letters. The record is of a person who has died; add the rest on its page.')}
        state={state}
      />
      <EvidenceUploader
        label={t('Evidence')}
        hint={t('Optional. JPEG, PNG, WebP or PDF, up to 20 MB each: a scan of the page, a photo of the certificate. Staff only.')}
        discard={discardEvidenceAction}
        inputId={fieldId(formId, 'evidenceIds')}
        error={state.status === 'error' ? state.fields?.evidenceIds : undefined}
      />
      <div>
        <SubmitButton pending={pending} pendingLabel={t('Adding…')}>
          {t('Add the link')}
        </SubmitButton>
      </div>
    </form>
  );
}

/** How sure the archive is of a link, and its public source line (P1-3, ADR 0077). */
function CertaintyFields({ formId, state, t, labels }: { formId: string; state: FormState; t: AdminT; labels: ReturnType<typeof linkLabels> }) {
  return (
    <>
      <SelectField
        form={formId}
        name="certainty"
        label={labels.certainty}
        autoComplete="off"
        hint={t('Shown on the public pages in words and by the line. Documented: a written record of the time. Traditional account: told within the lineage. Disputed by historians: sources disagree.')}
        state={state}
        defaultValue="documented"
        className="max-w-[34rem]"
      >
        <option value="documented">{t('Documented')}</option>
        <option value="traditional">{t('Traditional account')}</option>
        <option value="disputed">{t('Disputed by historians')}</option>
      </SelectField>
      <TextField
        form={formId}
        name="publicSource"
        label={labels.publicSource}
        optional
        autoComplete="off"
        maxLength={300}
        hint={t('Shown to everyone after "According to", for example "the hall\'s oral history". Keep private notes in Source.')}
        state={state}
        className="max-w-[40rem]"
      />
    </>
  );
}

/** "End this link": a link entered by mistake is ended with a reason (never deleted). */
export function EndLinkForm({
  relationshipId,
  slug,
  idempotencyKey,
  initial,
  fromLinks = false,
}: {
  relationshipId: string;
  slug: string;
  idempotencyKey: string;
  initial?: FormState | null;
  /** Posted from the links grid: come back there. */
  fromLinks?: boolean;
}) {
  const t = useAdminT();
  const [state, action, pending] = useActionState(endLinkAction, initial ?? IDLE);
  const fixed = `${LINK_END_FORM}-${relationshipId}`;
  const generatedId = useFormId(fixed);
  const formId = initial ? fixed : generatedId;
  useFocusOnError(formId, state);
  return (
    <form id={formId} action={action} noValidate aria-busy={pending || undefined} className="grid gap-3" data-testid="link-end-form">
      <FormMessage form={formId} state={state} single />
      <input type="hidden" name="relationshipId" value={relationshipId} />
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      {fromLinks ? <input type="hidden" name="view" value="links" /> : null}
      <TextAreaField form={formId} name="reason" label={t('Reason for ending this link')} maxLength={2000} rows={2} hint={t('Required. The link leaves the public pages; its history stays.')} state={state} />
      <div>
        <SubmitButton pending={pending} pendingLabel={t('Ending…')} variant="danger">
          {t('End this link')}
        </SubmitButton>
      </div>
    </form>
  );
}
