'use client';

// "Add a photo" of a record kept by the archive (owner feedback 2026-12-11, ADR 0092). With
// JavaScript the photo goes straight to archiveEditor.addPhoto through /api/rpc (as a member's
// gallery upload: a photo of up to 5 MB is larger than a Server Action's body), then the page
// reloads at its outcome. Without it the form posts to the Server Action, which takes smaller files.

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { FormMessage, TextField } from '@/components/account/fields';
import { useAdminT } from '@/components/admin/i18n/client';
import { MAX_BYTES, MAX_MB, messageOf, uploadRpc } from '@/components/gallery/rpc';
import { buttonVariants } from '@/components/ui/button-variants';
import { type FormState, fieldId, IDLE } from '@/lib/form-state';
import { RECORD_PHOTO_ADD_FORM } from '../../../archive/form-ids';
import { addRecordPhotoAction } from '../../../archive/record-actions';

export function RecordPhotoUploader({ personId, slug, initial }: { personId: string; slug: string; initial: FormState | null }) {
  const t = useAdminT();
  const router = useRouter();
  const [state, setState] = useState<FormState>(initial ?? IDLE);
  const [busy, setBusy] = useState(false);
  const form = RECORD_PHOTO_ADD_FORM;

  async function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const file = data.get('file');
    const caption = String(data.get('caption') ?? '').trim();
    const refuse = (message: string) => setState({ status: 'error', message, fields: { file: message }, values: { caption } });
    if (!(file instanceof File) || file.size === 0) return refuse(t('Choose a photo.'));
    if (file.size > MAX_BYTES) return refuse(t('This file is larger than {mb} MB. Choose a smaller copy.', { mb: MAX_MB }));
    setBusy(true);
    const problem = await uploadRpc('/api/rpc/archiveEditor/addPhoto', { personId, caption: caption || null }, file).then(
      async (response) => (response.ok ? null : await messageOf(response, 'That did not work. Try again.')),
      () => 'The connection failed. Try again.',
    );
    setBusy(false);
    if (problem) return refuse(t(problem));
    router.push(`/admin/review/records/${slug}?done=photo-added&n=${Date.now().toString(36)}#outcome`);
    router.refresh();
  }

  return (
    <form id={form} action={addRecordPhotoAction.bind(null, IDLE)} onSubmit={send} encType="multipart/form-data" noValidate aria-busy={busy || undefined} className="grid gap-4 rounded-sm border border-border-subtle p-4" data-testid="record-photo-form">
      <h3 className="font-display text-xl">{t('Add a photo')}</h3>
      <FormMessage form={form} state={state} single />
      <input type="hidden" name="personId" value={personId} />
      <input type="hidden" name="slug" value={slug} />
      <div className="grid gap-1.5">
        <label htmlFor={fieldId(form, 'file')} className="text-sm font-semibold">
          {t('Photo')}
        </label>
        <input
          id={fieldId(form, 'file')}
          name="file"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          aria-describedby={`${fieldId(form, 'file')}-hint`}
          aria-invalid={state.status === 'error' && state.fields?.file ? true : undefined}
          className="min-h-11 text-ui"
        />
        <p id={`${fieldId(form, 'file')}-hint`} className="text-sm text-fg-muted">
          {t('JPEG, PNG or WebP, up to {mb} MB. Its metadata and location are removed.', { mb: MAX_MB })}
        </p>
        {state.status === 'error' && state.fields?.file ? <p className="text-sm text-danger">{state.fields.file}</p> : null}
      </div>
      <TextField form={form} name="caption" label={t('Caption')} optional autoComplete="off" maxLength={200} defaultValue={state.values?.caption} state={IDLE} className="max-w-[34rem]" />
      <div>
        <button type="submit" aria-disabled={busy || undefined} className={buttonVariants({ variant: 'secondary', size: 'lg' })} data-testid="record-photo-add">
          {busy ? t('Uploading…') : t('Add the photo')}
        </button>
      </div>
    </form>
  );
}
