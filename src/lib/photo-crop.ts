// The visible part of a photo (ADR 0103): the square its owner chose for the round profile picture,
// the lineage cards and the gallery's thumbnails. Pure arithmetic, shared by the editor in the
// browser and the renderer on the server (src/server/storage/photo.ts), so both cut the same square.
//
// Everything is a share of the upright photo, not pixels, so one choice fits the uploaded original
// and the smaller whole photo that is stored: `size` is the square's side as a share of the photo's
// shorter side (1: the largest square), `x` and `y` the square's left and top edges as shares of
// the photo's width and height.

export interface PhotoCrop {
  x: number;
  y: number;
  size: number;
}

/** The smallest square, in pixels of the photo: the smallest rendition (PHOTO_MIN_SIDE). */
export const CROP_MIN_SIDE = 96;
/** The closest zoom of the editor: a quarter of the shorter side, so the picture stays sharp. */
export const CROP_MAX_ZOOM = 4;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** The closest zoom this photo allows: never a square under CROP_MIN_SIDE pixels. */
export function maxZoom(width: number, height: number): number {
  return clamp(Math.min(width, height) / CROP_MIN_SIDE, 1, CROP_MAX_ZOOM);
}

/**
 * The largest square: what a photo without a chosen part shows. In the middle of a wide photo; in a
 * tall one nearer the top, a quarter of the spare height down, where people's heads are (staging
 * test 2026-12-29: the middle cut them off).
 */
export function defaultCrop(width: number, height: number): PhotoCrop {
  const side = Math.min(width, height);
  return { x: (width - side) / 2 / width, y: (height - side) / 4 / height, size: 1 };
}

/** The crop kept inside the photo and within the zoom limits. */
export function clampCrop(crop: PhotoCrop, width: number, height: number): PhotoCrop {
  const shorter = Math.min(width, height);
  const size = clamp(crop.size, 1 / maxZoom(width, height), 1);
  return {
    x: clamp(crop.x, 0, 1 - (size * shorter) / width),
    y: clamp(crop.y, 0, 1 - (size * shorter) / height),
    size,
  };
}

/** The crop moved by a share of the photo's width and height. */
export function moveCrop(crop: PhotoCrop, dx: number, dy: number, width: number, height: number): PhotoCrop {
  return clampCrop({ ...crop, x: crop.x + dx, y: crop.y + dy }, width, height);
}

/** The crop at another zoom (1: the largest square) around the same middle. */
export function zoomCrop(crop: PhotoCrop, zoom: number, width: number, height: number): PhotoCrop {
  const shorter = Math.min(width, height);
  const size = 1 / clamp(zoom, 1, maxZoom(width, height));
  const change = ((crop.size - size) * shorter) / 2;
  return clampCrop({ x: crop.x + change / width, y: crop.y + change / height, size }, width, height);
}

/** The square in whole pixels of a photo of this size, always inside it. */
export function cropRect(crop: PhotoCrop, width: number, height: number): { left: number; top: number; side: number } {
  const kept = clampCrop(crop, width, height);
  const side = clamp(Math.round(kept.size * Math.min(width, height)), 1, Math.min(width, height));
  return {
    left: clamp(Math.round(kept.x * width), 0, width - side),
    top: clamp(Math.round(kept.y * height), 0, height - side),
    side,
  };
}
