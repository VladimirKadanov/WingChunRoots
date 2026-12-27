'use client';
'use no memo';

// The archival edit of a record's page (src/app/admin/review/records/[slug]). Apart from the forms of a case (./forms.tsx), so that the
// record's page, which is at its JavaScript budget, does not carry those.

import { useActionState, useState } from 'react';
import { FormMessage, SelectField, SubmitButton, TextField, useFocusOnError, useFormId } from '@/components/account/fields';
import { useAdminT } from '@/components/admin/i18n/client';
import { TextAreaField } from '@/components/account/textarea-field';
import { EvidenceUploader } from '@/components/evidence/uploader';
import { fieldId, type FormState, IDLE } from '@/lib/form-state';
import type { ArchiveRecordView } from '@/server/services/review';
import { discardEvidenceAction } from '../../dashboard/teachers/historical/actions';
import { archiveUpdateAction } from './actions';
import { ARCHIVE_FORM } from './form-ids';
import { BIO_MARKS_HINT } from '@/lib/bio-hint';
import { pasteBio } from '@/lib/bio-paste-handler';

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
