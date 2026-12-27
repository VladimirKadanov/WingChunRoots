'use client';

// The profile picture that opens (ADR 0102): the round picture beside the name is a link to the
// whole photo, so it opens without JavaScript too; with it, the gallery's viewer opens on the profile
// photo, and the person's other photos follow with Previous and Next (./gallery-viewer.tsx).

import { type ReactNode, Suspense, useState } from 'react';

import type { GalleryPhotoDto } from '@/server/dto/gallery';
import { GalleryViewer, loadViewer } from './gallery-grid';

export function ProfilePhotoLink({ photos, index, name, children }: { photos: readonly GalleryPhotoDto[]; index: number; name: string; children: ReactNode }) {
  const [open, setOpen] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  return (
    <>
      <a
        href={photos[index]!.full}
        aria-label={`Open the photo of ${name}`}
        data-testid="profile-photo-link"
        className="mt-1 block shrink-0 cursor-zoom-in rounded-full outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus"
        onPointerEnter={() => void loadViewer()}
        onFocus={() => void loadViewer()}
        onClick={(event) => {
          // A new tab or window (a modifier, the middle button) still gets the image itself.
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
          event.preventDefault();
          setLoaded(true);
          setOpen(index);
        }}
      >
        {children}
      </a>
      {loaded ? (
        <Suspense fallback={null}>
          <GalleryViewer photos={photos} name={name} index={open} onIndexChange={setOpen} />
        </Suspense>
      ) : null}
    </>
  );
}
