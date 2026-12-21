'use client';
'use no memo';

// The archive editor's "New historical record" form (milestone M26, docs/adr/0034-archive-editor.md),
// on /admin/archive/people only. Its own module, apart from ./forms.tsx (ADR 0097): the archive pages
// sit at their 170 kB JavaScript budget, and a client module's every export travels with each route
// that imports one of them, so the lineage pages no longer carry this form and this page no longer
// carries the lineage and link forms. Posts to createRecordAction like before (./actions.ts) and works
// without JavaScript.

import { useActionState } from 'react';

import { useAdminT } from '@/components/admin/i18n/client';
import type { AdminT } from '@/components/admin/i18n/translate';
import { CheckboxField, FormMessage, SelectField, SubmitButton, TextField, useFocusOnError, useFormId } from '@/components/account/fields';
import { TextAreaField } from '@/components/account/textarea-field';
import { EvidenceUploader } from '@/components/evidence/uploader';
import { fieldId, type FormState, IDLE } from '@/lib/form-state';
import { BIO_MARKS_HINT } from '@/lib/bio-hint';
import { pasteBio } from '@/lib/bio-paste-handler';
import { discardEvidenceAction } from '../../dashboard/teachers/historical/actions';
import { createRecordAction } from './actions';
import { RECORD_CREATE_FORM } from './form-ids';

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
  consentBy: t('Who agreed'),
  consentNote: t('How the consent was given'),
  allowDuplicate: t('This is another person with the same name'),
});

/** A new historical record kept by the platform: private until one of its links is verified. */
export function CreateRecordForm({
  scripts,
  back,
  backTeacher,
  backStudent,
  name,
  initial,
  admin = false,
}: {
  scripts: { lang: string; label: string }[];
  back?: string;
  /** The teacher or the student already chosen on the lineage page the form was opened from. */
  backTeacher?: string;
  backStudent?: string;
  name?: string;
  initial?: FormState | null;
  /** ADR 0099: an administrator may record a living person at their own discretion. */
  admin?: boolean;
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
        hint={t('“Deceased” can be shown at once, “Living” with the consent below. “Not known whether alive” stays hidden until a death is recorded.')}
        state={state}
        defaultValue="deceased"
        className="max-w-[34rem]"
      >
        <option value="deceased">{t('Deceased')}</option>
        <option value="living">{t('Living (with their consent)')}</option>
        <option value="unknown">{t('Not known whether alive (stays hidden)')}</option>
      </SelectField>
      {/* Tester feedback 2026-12-16 (ADR 0098): an elder who will not register, entered with consent. */}
      <fieldset className="grid gap-3 sm:max-w-[34rem]">
        <legend className="mb-1 text-ui font-semibold">{t('For a living person only')}</legend>
        <SelectField form={formId} name="consentBy" label={labels.consentBy} optional autoComplete="off" state={state} defaultValue="">
          <option value="">{t('Choose who agreed')}</option>
          <option value="person">{t('The person')}</option>
          <option value="family">{t('Their family')}</option>
          {admin ? <option value="admin">{t('Nobody: an administrator decided')}</option> : null}
        </SelectField>
        <TextAreaField
          form={formId}
          name="consentNote"
          label={labels.consentNote}
          optional
          rows={2}
          maxLength={500}
          hint={t('When and how they agreed to be listed (in person, by phone, in writing), or why an administrator decided. Staff only. They can claim the record later.')}
          state={state}
        />
      </fieldset>
      {/* Journey review 2026-11-26 (P1-3, ADR 0077): the era the public pages show. */}
      <TextField form={formId} name="era" label={labels.era} optional autoComplete="off" maxLength={60} hint={t('In English, shown after the years: "active 1850s to 1880s".')} state={state} className="max-w-[34rem]" />
      <TextAreaField form={formId} name="bio" label={labels.bio} hint={t(BIO_MARKS_HINT)} onPaste={pasteBio} optional maxLength={20000} rows={8} lang="en" state={state} className="max-w-[40rem]" />
      {/* Owner feedback 2026-12-11 (ADR 0092): public at once, before its links. */}
      <CheckboxField
        form={formId}
        name="showPublicly"
        label={t('Show this record on the public pages now')}
        hint={t('For a person who has died, or a living person with consent. Unticked, it stays hidden until shown from its page or linked.')}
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
