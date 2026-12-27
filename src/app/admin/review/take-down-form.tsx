'use client';
'use no memo';

// "Take record down" and "Restore record", on a record's page and on a case (each in its own small
// module: both pages are at their JavaScript budget).

import { useActionState } from 'react';
import { FormMessage, useFocusOnError, useFormId } from '@/components/account/fields';
import { useAdminT } from '@/components/admin/i18n/client';
import { TextAreaField } from '@/components/account/textarea-field';
import { type FormState, IDLE } from '@/lib/form-state';
import { restoreAction, takeDownAction } from './actions';
import { RESTORE_FORM, TAKEDOWN_FORM } from './form-ids';
import { Button } from './form-button';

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
    <form id={formId} data-keep={fixed} action={action} noValidate aria-busy={pending || undefined} className="grid gap-3" data-testid={held ? 'restore-form' : 'takedown-form'}>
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
