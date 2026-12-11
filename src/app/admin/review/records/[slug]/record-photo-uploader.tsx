'use client';

// "Add a photo" of a record kept by the archive, with JavaScript (owner feedback 2026-12-11, ADR 0092).
// The server renders the plain form (record-extras.tsx), which posts to the Server Action and works
// without JavaScript, but a Server Action takes a body of about 1 MB. Once the page has its script,
// this module (loaded with React.lazy, outside the page's initial JavaScript) takes over the form's
// submit and sends the photo, up to 5 MB, straight to archiveEditor.addPhoto through /api/rpc, as a
// member's gallery upload does, then reloads the page at its outcome. It renders nothing and imports
// nothing shared, so loading it later does not move shared code between the panel's chunks.

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

export interface UploaderWords {
  choose: string;
  tooLarge: string;
  busy: string;
  failed: string;
  offline: string;
  /** The panel's words for the refusals the server may answer with (English → shown text). */
  messages: Record<string, string>;
}

export default function RecordPhotoUploader({ formId, personId, slug, maxBytes, words }: { formId: string; personId: string; slug: string; maxBytes: number; words: UploaderWords }) {
  const router = useRouter();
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
      busy = true;
      const label = button?.textContent ?? '';
      if (button) {
        button.textContent = words.busy;
        button.setAttribute('aria-disabled', 'true');
      }
      say('');
      const body = new FormData();
      body.set('data', JSON.stringify({ json: { personId, caption: caption || null, file: {} }, maps: [['file']] }));
      body.set('0', file);
      let problem: string | null = null;
      try {
        const response = await fetch('/api/rpc/archiveEditor/addPhoto', { method: 'POST', body, credentials: 'same-origin' });
        if (!response.ok) {
          const answer = (await response.json().catch(() => null)) as { message?: unknown; json?: { message?: unknown } } | null;
          const message = answer?.json?.message ?? answer?.message;
          problem = typeof message === 'string' && message ? (words.messages[message] ?? message) : words.failed;
        }
      } catch {
        problem = words.offline;
      }
      busy = false;
      if (button) {
        button.textContent = label;
        button.removeAttribute('aria-disabled');
      }
      if (problem) return say(problem);
      router.push(`/admin/review/records/${slug}?done=photo-added&n=${Date.now().toString(36)}#outcome`);
      router.refresh();
    };
    form.addEventListener('submit', onSubmit);
    return () => form.removeEventListener('submit', onSubmit);
  }, [formId, personId, slug, maxBytes, words, router]);
  return null;
}
