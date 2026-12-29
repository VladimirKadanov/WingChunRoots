'use client';

// The editor of a photo's visible part (ADR 0103), loaded by ./photo-cropper.tsx on first use: the
// photo behind a square frame with the circle of the profile picture drawn in it. The photo is
// dragged with a finger or the mouse, zoomed with the slider or two fingers, and, without dragging
// (WCAG 2.5.7) and with a keyboard, moved with two more sliders. It only chooses: the server cuts
// the square (src/server/storage/photo.ts) with the same arithmetic (src/lib/photo-crop.ts).

import { type PointerEvent, useId, useRef, useState } from 'react';

import { AlertIcon } from '@/components/icons';
import { buttonVariants } from '@/components/ui/button-variants';
import { Dialog } from '@/components/ui/dialog';
import { releaseLayerEntry } from '@/components/ui/use-back-to-close';
import { defaultCrop, clampCrop, CROP_MIN_SIDE, maxZoom, moveCrop, zoomCrop } from '@/lib/photo-crop';
import type { CropRequest, CropSource } from './photo-cropper';
import type { CropWords } from './words';

/** The file's address in this page and its upright size, or null when it cannot be shown or cut. */
export function measureFile(file: File): Promise<CropSource | null> {
  const src = URL.createObjectURL(file);
  return new Promise((resolve) => {
    const image = new Image();
    const give = (source: CropSource | null) => {
      if (!source) URL.revokeObjectURL(src);
      resolve(source);
    };
    image.onload = () => {
      const { naturalWidth: width, naturalHeight: height } = image;
      give(Math.min(width, height) >= CROP_MIN_SIDE ? { src, width, height } : null);
    };
    image.onerror = () => give(null);
    image.src = src;
  });
}

const percent = (value: number) => `${value * 100}%`;

export default function CropEditor({ request, words, onClose }: { request: CropRequest; words: CropWords; onClose: () => void }) {
  const id = useId();
  const { src, width, height } = request;
  const [crop, setCrop] = useState(() => clampCrop(request.crop ?? defaultCrop(width, height), width, height));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const pointers = useRef(new Map<number, { x: number; y: number }>());

  // The square's side as shares of the photo's width and height: the frame shows exactly it.
  const shorter = Math.min(width, height);
  const across = (crop.size * shorter) / width;
  const down = (crop.size * shorter) / height;
  const zoom = 1 / crop.size;
  const closest = maxZoom(width, height);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const from = pointers.current.get(event.pointerId);
    if (!from || busy) return;
    const to = { x: event.clientX, y: event.clientY };
    pointers.current.set(event.pointerId, to);
    const side = event.currentTarget.clientWidth;
    const other = [...pointers.current].find(([key]) => key !== event.pointerId)?.[1];
    // With two fingers the photo follows their middle, and their distance is the zoom.
    const share = other ? 2 : 1;
    const dx = (to.x - from.x) / share / side;
    const dy = (to.y - from.y) / share / side;
    const spread = other ? Math.hypot(to.x - other.x, to.y - other.y) / Math.max(1, Math.hypot(from.x - other.x, from.y - other.y)) : 1;
    setCrop((now) => {
      const next = spread === 1 ? now : zoomCrop(now, spread / now.size, width, height);
      return moveCrop(next, (-dx * next.size * shorter) / width, (-dy * next.size * shorter) / height, width, height);
    });
  };
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId);
  };

  async function save() {
    if (busy) return;
    setBusy(true);
    setProblem('');
    const refusal = await request.save(crop).catch(() => words.offline);
    if (refusal !== null) {
      setBusy(false);
      setProblem(refusal);
      return;
    }
    if (request.leaves) releaseLayerEntry();
    onClose();
    request.saved();
  }

  const slider = (key: string, label: string, value: number, min: number, max: number, onChange: (value: number) => void) => (
    <div className="grid grid-cols-[8rem_minmax(0,1fr)] items-center gap-3">
      <label htmlFor={`${id}-${key}`} className="text-ui">
        {label}
      </label>
      <input
        id={`${id}-${key}`}
        type="range"
        min={min}
        max={max}
        step={(max - min) / 100 || 1}
        value={value}
        // Nothing to move on a side the square already fills.
        disabled={max - min < 0.001}
        aria-valuetext={`${Math.round(((value - min) / (max - min || 1)) * 100)}%`}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
        className="min-h-11 w-full min-w-0 cursor-pointer accent-fg disabled:cursor-default disabled:opacity-60"
        data-testid={`crop-${key}`}
      />
    </div>
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      title={words.title}
      closeLabel={words.close}
      footer={
        <>
          <button type="button" className={buttonVariants({ variant: 'secondary' })} aria-disabled={busy || undefined} onClick={() => !busy && onClose()} data-testid="crop-cancel">
            {words.cancel}
          </button>
          <button type="button" className={buttonVariants({ variant: 'primary' })} aria-disabled={busy || undefined} onClick={() => void save()} data-testid="crop-save">
            {busy ? words.saving : words.save}
          </button>
        </>
      }
    >
      <div className="grid gap-4" data-testid="crop-editor">
        <div
          className="relative mx-auto aspect-square w-full max-w-[clamp(8rem,calc(100dvh-26.5rem),20rem)] cursor-grab touch-none overflow-hidden rounded-sm border border-border-strong bg-surface-1 select-none active:cursor-grabbing"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          data-testid="crop-frame"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt=""
            draggable={false}
            className="pointer-events-none absolute max-w-none"
            style={{ width: percent(1 / across), height: percent(1 / down), left: percent(-crop.x / across), top: percent(-crop.y / down) }}
          />
          <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-full border border-border-strong shadow-[0_0_0_20rem_var(--scrim)]" />
        </div>
        <p className="text-sm text-fg-muted">{words.hint}</p>
        <div className="grid gap-1">
          {slider('zoom', words.zoom, zoom, 1, closest, (value) => setCrop((now) => zoomCrop(now, value, width, height)))}
          <details>
            <summary className="link inline-flex min-h-11 cursor-pointer items-center text-ui">{words.sliders}</summary>
            {slider('across', words.across, crop.x, 0, 1 - across, (value) => setCrop((now) => clampCrop({ ...now, x: value }, width, height)))}
            {slider('down', words.down, crop.y, 0, 1 - down, (value) => setCrop((now) => clampCrop({ ...now, y: value }, width, height)))}
          </details>
        </div>
        <p role="alert" className="flex items-start gap-1.5 text-sm text-danger empty:hidden" data-testid="crop-problem">
          {problem ? (
            <>
              <AlertIcon size={16} className="mt-0.5 shrink-0" />
              {problem}
            </>
          ) : null}
        </p>
      </div>
    </Dialog>
  );
}
