'use server';

// The Server Actions of a photo's page in the control panel (ADR 0104): thin wrappers over
// archiveEditor.updatePhoto, .namePhotoPerson and .unnamePhotoPerson (src/server/rpc/parity.ts).

import { textValue } from '@/lib/form-data';
import type { FormState } from '@/lib/form-state';
import { PHOTO_DETAILS_FORM, photoPersonFormId } from '../form-ids';
import { postedUuid, runForm } from '../run-form';

const photoPage = (id: string) => (id ? `/admin/archive/photos/${id}` : '/admin/archive/people');

/** "Save" (archiveEditor.updatePhoto). */
export async function savePhotoDetailsAction(_previous: FormState, form: FormData): Promise<void> {
  const photoId = postedUuid(form, 'photoId');
  const values = { caption: textValue(form, 'caption', 800), takenYear: textValue(form, 'takenYear', 20), takenPlace: textValue(form, 'takenPlace', 480) };
  await runForm({ form: PHOTO_DETAILS_FORM, page: photoPage(photoId), values }, async (c) => {
    await c.archiveEditor.updatePhoto({ photoId, caption: values.caption || null, takenYear: values.takenYear || null, takenPlace: values.takenPlace || null });
    return { page: photoPage(photoId), done: 'saved' };
  });
}

/** "Name in the photo" (archiveEditor.namePhotoPerson). */
export async function namePhotoPersonAction(_previous: FormState, form: FormData): Promise<void> {
  const photoId = postedUuid(form, 'photoId');
  const personId = postedUuid(form, 'personId');
  const query = textValue(form, 'q', 200);
  await runForm({ form: photoPersonFormId('add', personId), page: query ? `${photoPage(photoId)}?q=${encodeURIComponent(query)}` : photoPage(photoId) }, async (c) => {
    await c.archiveEditor.namePhotoPerson({ photoId, personId });
    return { page: photoPage(photoId), done: 'named' };
  });
}

/** "Remove from the photo" (archiveEditor.unnamePhotoPerson). */
export async function unnamePhotoPersonAction(_previous: FormState, form: FormData): Promise<void> {
  const photoId = postedUuid(form, 'photoId');
  const personId = postedUuid(form, 'personId');
  await runForm({ form: photoPersonFormId('remove', personId), page: photoPage(photoId) }, async (c) => {
    await c.archiveEditor.unnamePhotoPerson({ photoId, personId });
    return { page: photoPage(photoId), done: 'unnamed' };
  });
}
