'use client';

// "Choose the visible part" (ADR 0103): what a photo control needs to open the editor
// (./editor.tsx), which is loaded on first use, so it adds nothing to a page's first JavaScript.

import { lazy, Suspense } from 'react';

import type { PhotoCrop } from '@/lib/photo-crop';
import { CROP_WORDS, type CropWords } from './words';

const loadEditor = () => import('./editor');
const CropEditor = lazy(loadEditor);

/** A photo the editor can show: its address and its upright size. */
export interface CropSource {
  src: string;
  width: number;
  height: number;
}

export interface CropRequest extends CropSource {
  /** The part shown now; null for the centred square. */
  crop: PhotoCrop | null;
  /** Sends the choice: null once it is saved, or the refusal in words (the editor stays open). */
  save: (crop: PhotoCrop) => Promise<string | null>;
  /** After the save, with the editor closed. */
  saved: () => void;
  /** `saved` goes to another address with router.replace(), which takes the dialog's history entry. */
  leaves?: boolean;
}

/**
 * A chosen file as the editor shows it, or null when this browser cannot read it or it is too small
 * to choose a part of: such a file is sent as it is, and the server says what is wrong with it.
 */
export async function cropSourceOf(file: File): Promise<CropSource | null> {
  return (await loadEditor()).measureFile(file);
}

export function PhotoCropper({ request, onClose, words = CROP_WORDS }: { request: CropRequest | null; onClose: () => void; words?: CropWords }) {
  if (!request) return null;
  const close = () => {
    if (request.src.startsWith('blob:')) URL.revokeObjectURL(request.src);
    onClose();
  };
  return (
    <Suspense fallback={null}>
      <CropEditor key={request.src} request={request} words={words} onClose={close} />
    </Suspense>
  );
}
