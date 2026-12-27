'use client';

// "Add a photo" of a record kept by the archive, with JavaScript (owner feedback 2026-12-11, ADR 0092).
// The server renders the plain form (record-extras.tsx), which posts to the Server Action and works
// without JavaScript, but a Server Action takes a body of about 1 MB. Once the page has its script,
// this module (loaded with React.lazy, outside the page's initial JavaScript) takes over the form's
// submit and sends the photo, up to 5 MB, straight to archiveEditor.addPhoto through /api/rpc, as a
// member's gallery upload does, then reloads the page at its outcome.
//
// ADR 0102: it also opens "Choose the visible part" (src/components/photo-crop/) for the photo that is
// or becomes the profile photo: the record's first photo before it is sent, "Use as the profile photo"
// in place of the plain form's submit, and "Adjust the visible part" (hidden until this script runs).

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

import { cropSourceOf, type CropRequest, PhotoCropper } from '@/components/photo-crop/photo-cropper';
import type { CropWords } from '@/components/photo-crop/words';
import type { PhotoCrop } from '@/lib/photo-crop';
import type { PersonGalleryPhotoDto } from '@/server/dto/gallery';

export interface UploaderWords {
  choose: string;
  tooLarge: string;
  busy: string;
  failed: string;
  offline: string;
  /** The panel's words for the refusals the server may answer with (English → shown text). */
  messages: Record<string, string>;
  crop: CropWords;
}

/** The refusal of a call in the panel's words, or null when it worked. */
async function refusalOf(call: () => Promise<Response>, words: UploaderWords): Promise<string | null> {
  try {
    const response = await call();
    if (response.ok) return null;
    const answer = (await response.json().catch(() => null)) as { message?: unknown; json?: { message?: unknown } } | null;
    const message = answer?.json?.message ?? answer?.message;
    return typeof message === 'string' && message ? (words.messages[message] ?? message) : words.failed;
  } catch {
    return words.offline;
  }
}


/** The record's page at an outcome (page.tsx), new each time so that the same one shows again. */
const outcome = (slug: string, done: string) => `/admin/review/records/${slug}?done=${done}&n=${Date.now().toString(36)}#outcome`;

export interface UploaderProps {
  formId: string;
  /** The list of the record's photos, whose "Use as" forms and "Adjust" buttons carry the photo's id. */
  listId: string;
  personId: string;
  slug: string;
  maxBytes: number;
  photos: readonly PersonGalleryPhotoDto[];
  words: UploaderWords;
}

export default function RecordPhotoUploader({ formId, listId, personId, slug, maxBytes, photos, words }: UploaderProps) {
  const router = useRouter();
  const [request, setRequest] = useState<CropRequest | null>(null);

  useEffect(() => {
    const list = document.getElementById(listId);
    if (!list) return;
    const adjust = list.querySelectorAll<HTMLElement>('[data-photo-adjust]');
    for (const button of adjust) button.hidden = false;
    const open = (photoId: string | undefined) => {
      const photo = photos.find((p) => p.id === photoId);
      if (!photo) return false;
      setRequest({
        src: photo.full,
        width: photo.width,
        height: photo.height,
        crop: photo.crop,
        save: (crop) =>
          refusalOf(
            () =>
              fetch('/api/rpc/archiveEditor/setProfilePhoto', {
                method: 'POST',
                body: JSON.stringify({ json: { personId, photoId: photo.id, crop } }),
                credentials: 'same-origin',
                headers: { 'content-type': 'application/json' },
              }),
            words,
          ),
        leaves: true,
        saved: () => {
          router.replace(outcome(slug, photo.isProfile ? 'photo-adjusted' : 'profile-photo'));
          router.refresh();
        },
      });
      return true;
    };
    const onSubmit = (event: SubmitEvent) => {
      const form = event.target as HTMLFormElement;
      if (form.dataset.photoProfile && open(form.dataset.photoProfile)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const onClick = (event: MouseEvent) => {
      const button = (event.target as Element).closest<HTMLElement>('[data-photo-adjust]');
      if (button) open(button.dataset.photoAdjust);
    };
    // Captured, before React's own submit of the form's Server Action.
    list.addEventListener('submit', onSubmit, true);
    list.addEventListener('click', onClick);
    return () => {
      list.removeEventListener('submit', onSubmit, true);
      list.removeEventListener('click', onClick);
    };
  }, [listId, photos, personId, slug, words, router]);

  useEffect(() => {
    const form = document.getElementById(formId);
    if (!(form instanceof HTMLFormElement)) return;
    const status = form.querySelector<HTMLElement>('[data-upload-status]');
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    let busy = false;
    const say = (text: string) => {
      if (!status) return;
      status.textContent = text;
      status.hidden = !text;
    };
    const onSubmit = async (event: SubmitEvent) => {
      event.preventDefault();
      if (busy) return;
      const data = new FormData(form);
      const file = data.get('file');
      if (!(file instanceof File) || file.size === 0) return say(words.choose);
      if (file.size > maxBytes) return say(words.tooLarge);
      const caption = String(data.get('caption') ?? '').trim();
      const send = (crop: PhotoCrop | null) => {
        const body = new FormData();
        body.set('data', JSON.stringify({ json: { personId, caption: caption || null, crop, file: {} }, maps: [['file']] }));
        body.set('0', file);
        return refusalOf(() => fetch('/api/rpc/archiveEditor/addPhoto', { method: 'POST', body, credentials: 'same-origin' }), words);
      };
      say('');
      // The first photo becomes the profile photo; a file this browser cannot show goes as it is.
      busy = true;
      const source = photos.some((p) => p.isProfile) ? null : await cropSourceOf(file).catch(() => null);
      if (source) {
        busy = false;
        setRequest({
          ...source,
          crop: null,
          save: send,
          leaves: true,
          saved: () => {
            router.replace(outcome(slug, 'photo-added'));
            router.refresh();
          },
        });
        return;
      }
      const label = button?.textContent ?? '';
      if (button) {
        button.textContent = words.busy;
        button.setAttribute('aria-disabled', 'true');
      }
      const problem = await send(null);
      busy = false;
      if (button) {
        button.textContent = label;
        button.removeAttribute('aria-disabled');
      }
      if (problem) return say(problem);
      router.push(outcome(slug, 'photo-added'));
      router.refresh();
    };
    form.addEventListener('submit', onSubmit);
    // From now on the script sends the photo (the end-to-end test waits for it).
    form.dataset.uploader = 'ready';
    return () => form.removeEventListener('submit', onSubmit);
  }, [formId, personId, slug, maxBytes, photos, words, router]);
  return <PhotoCropper request={request} onClose={() => setRequest(null)} words={words.crop} />;
}
