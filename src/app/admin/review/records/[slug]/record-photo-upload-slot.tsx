'use client';

// Loads the photo uploader of a record's page after hydration (ADR 0092): React.lazy keeps its code
// out of the page's initial JavaScript (the 170 kB budget). Without JavaScript nothing loads and the
// server-rendered form posts to the Server Action.

import { lazy, Suspense, useSyncExternalStore } from 'react';

import type { UploaderWords } from './record-photo-uploader';

const Uploader = lazy(() => import('./record-photo-uploader'));

const subscribe = () => () => {};

export function RecordPhotoUploadSlot(props: { formId: string; personId: string; slug: string; maxBytes: number; words: UploaderWords }) {
  const hydrated = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  if (!hydrated) return null;
  return (
    <Suspense fallback={null}>
      <Uploader {...props} />
    </Suspense>
  );
}
