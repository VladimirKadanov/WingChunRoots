'use client';

// The owner's photo controls on their own profile (milestone M14; docs/adr/0016-profile-photos.md):
// "Add photo" or "Change photo" and "Remove photo". The picker is a real `<input type="file">`
// (visually hidden, its label drawn as the button), so it works with a keyboard (Tab, then Enter or
// Space opens the system picker), a screen reader, a phone's browser and a mobile webview, with no
// drag and drop needed. The file goes to the procedures a native app uses too (photos.upload and
// photos.remove), here through the web's /api/rpc (plan §6.8; /api/v1 is the mobile contract) in
// oRPC's RPC form: a multipart body whose `data` part says where the file goes and whose part `0`
// is the file. The server checks everything again: the size before the body is read, the type by
// its magic bytes, the image re-encoded without EXIF and GPS. The 5 MB check here only spares a
// long wait (DEFAULT D07).
//
// ADR 0103: a chosen file first opens "Choose the visible part" (../photo-crop/), which sends the
// photo with the part; "Adjust photo" opens it again for the photo that is there.
//
// What happened is said in words in a polite status line, never by colour alone; a refusal also
// has the alert icon. The focus never falls to the page: after "Remove photo" (which disappears)
// it moves to the picker.

import { useRouter } from 'next/navigation';
import { useId, useRef, useState } from 'react';

import { AlertIcon } from '@/components/icons';
import { callRpc, MAX_BYTES, MAX_MB, refusalOf, type Status, uploadRpc } from '@/components/gallery/rpc';
import { cropSourceOf, type CropRequest, PhotoCropper } from '@/components/photo-crop/photo-cropper';
import { buttonVariants } from '@/components/ui/button-variants';
import { cx } from '@/lib/cx';
import { PHOTO_ACCEPT } from '@/lib/photo-accept';
import type { PersonGalleryPhotoDto } from '@/server/dto/gallery';

const UPLOAD_FAILED = 'The photo could not be uploaded. Try again.';

/** `photo`: the profile photo in the owner's gallery, for "Adjust photo"; null when it could not be read. */
export function PhotoControl({ hasPhoto, photo }: { hasPhoto: boolean; photo: PersonGalleryPhotoDto | null }) {
  const id = useId();
  const inputId = `${id}-file`;
  const hintId = `${id}-hint`;
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle', text: '' });
  const [request, setRequest] = useState<CropRequest | null>(null);
  const busy = status.kind === 'busy';

  async function upload(file: File) {
    if (file.size > MAX_BYTES) {
      setStatus({ kind: 'refused', text: `This file is larger than ${MAX_MB} MB. Choose a smaller copy.` });
      return;
    }
    if (busy) return;
    // What the browser cannot show goes to the server as it is, which says what is wrong with it.
    const source = await cropSourceOf(file).catch(() => null);
    if (source) {
      setStatus({ kind: 'idle', text: '' });
      setRequest({
        ...source,
        crop: null,
        save: (crop) => refusalOf(uploadRpc('/api/rpc/photos/upload', { crop }, file), UPLOAD_FAILED),
        saved: () => done(hasPhoto ? 'Photo changed.' : 'Photo added.'),
      });
      return;
    }
    setStatus({ kind: 'busy', text: 'Uploading the photo…' });
    const refusal = await refusalOf(uploadRpc('/api/rpc/photos/upload', {}, file), UPLOAD_FAILED);
    if (refusal !== null) setStatus({ kind: 'refused', text: refusal });
    else done(hasPhoto ? 'Photo changed.' : 'Photo added.');
  }

  function done(text: string) {
    setStatus({ kind: 'done', text });
    router.refresh();
  }

  /** "Adjust photo": another part of the same photo (gallery.setProfile with `crop`). */
  function adjust(current: PersonGalleryPhotoDto) {
    if (busy) return;
    setStatus({ kind: 'idle', text: '' });
    setRequest({
      src: current.full,
      width: current.width,
      height: current.height,
      crop: current.crop,
      save: (crop) => refusalOf(callRpc('/api/rpc/gallery/setProfile', { photoId: current.id, crop }), 'The photo could not be changed. Try again.'),
      saved: () => done('Photo adjusted.'),
    });
  }

  async function remove() {
    if (busy) return;
    setStatus({ kind: 'busy', text: 'Removing the photo…' });
    const refusal = await refusalOf(callRpc('/api/rpc/photos/remove', {}), 'The photo could not be removed. Try again.');
    if (refusal !== null) {
      setStatus({ kind: 'refused', text: refusal });
      return;
    }
    // The button goes away with the photo: the focus moves to the picker, never to the page.
    input.current?.focus();
    done('Photo removed.');
  }

  return (
    <div className="grid gap-2" data-testid="photo-control">
      <div className="flex flex-wrap items-center gap-2">
        {/* The input stays focusable while a photo uploads (aria-disabled), so the focus is kept. */}
        <input
          ref={input}
          id={inputId}
          type="file"
          accept={PHOTO_ACCEPT}
          aria-describedby={hintId}
          aria-disabled={busy || undefined}
          onClick={(event) => {
            if (busy) event.preventDefault();
          }}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            // The same file can be chosen again after Cancel.
            event.currentTarget.value = '';
            if (file) void upload(file);
          }}
          data-testid="photo-input"
          className="peer sr-only"
        />
        <label
          htmlFor={inputId}
          className={cx(
            buttonVariants({ variant: 'secondary' }),
            'cursor-pointer peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus',
            busy && 'cursor-wait',
          )}
        >
          {hasPhoto ? 'Change photo' : 'Add photo'}
        </label>
        {hasPhoto && photo ? (
          <button type="button" onClick={() => adjust(photo)} aria-disabled={busy || undefined} className={cx(buttonVariants({ variant: 'secondary' }))} data-testid="photo-adjust">
            Adjust photo
          </button>
        ) : null}
        {hasPhoto ? (
          <form data-confirm="Remove the photo?" action={() => void remove()}>
            <button
              type="submit"
              aria-disabled={busy || undefined}
              className={cx(buttonVariants({ variant: 'ghost' }))}
              data-testid="photo-remove"
            >
              Remove photo
            </button>
          </form>
        ) : null}
      </div>
      <p id={hintId} className="text-sm text-fg-muted">
        JPEG, PNG or WebP, up to {MAX_MB} MB. You choose the part that shows; opening the picture shows all of it. Its location and camera details are removed. Everyone who can see your profile sees it.
      </p>
      <p role="status" className={cx('text-sm', status.kind === 'refused' ? 'flex items-start gap-1.5 text-danger' : 'text-fg-muted')} data-testid="photo-status" data-state={status.kind}>
        {status.kind === 'refused' ? <AlertIcon size={16} className="mt-0.5 shrink-0" /> : null}
        {status.kind === 'refused' ? (
          <span>
            <span className="font-semibold">Not changed:</span> {status.text}
          </span>
        ) : (
          status.text
        )}
      </p>
      <PhotoCropper request={request} onClose={() => setRequest(null)} />
    </div>
  );
}
