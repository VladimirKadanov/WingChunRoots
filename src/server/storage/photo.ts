// Profile photos (milestone M14; docs/adr/0016-profile-photos.md): what is stored of an upload.
// Built on the evidence rules of ./sanitize.ts and the same library (sharp; no new dependency):
//
//   - the type comes from the magic bytes only (sniffMime): JPEG, PNG or WebP. A PDF, a renamed
//     executable or anything else is refused, whatever its name or Content-Type;
//   - the image is decoded with the decompression-bomb guard of evidence (MAX_IMAGE_PIXELS) and
//     `failOn: 'error'`; an animated image keeps its first frame;
//   - `.rotate()` turns the pixels upright by the EXIF orientation first, so the photo stays
//     upright once that tag is gone;
//   - a square, the part its owner chose (ADR 0103) or the centre, is cut from it and encoded again as WebP at every size of PHOTO_SIZES (no
//     larger than the square itself: a small photo is never blown up); sharp copies no metadata
//     (no EXIF with its GPS position, no XMP, IPTC, ICC or comment) unless asked, and it is not.

import sharp from 'sharp';

import { centredCrop, cropRect, type PhotoCrop } from '../../lib/photo-crop';
import { PHOTO_FULL_MAX_SIDE, PHOTO_MIN_SIDE, PHOTO_RENDITION_MAX_BYTES, PHOTO_SIZES } from '../db/schema/common';
import { ImageRefused, MAX_IMAGE_PIXELS, sniffMime } from './sanitize';

export type PhotoSize = (typeof PHOTO_SIZES)[number];

export class PhotoRefused extends Error {
  constructor(readonly reason: 'not_image' | 'unreadable' | 'too_large' | 'too_small') {
    super(
      reason === 'not_image'
        ? 'The file is not a JPEG, PNG or WebP image.'
        : reason === 'too_large'
          ? 'The image is larger than the limit.'
          : reason === 'too_small'
            ? 'The image is too small.'
            : 'The image could not be read.',
    );
    this.name = 'PhotoRefused';
  }
}

export interface RenderedPhoto {
  /** The side of the largest rendition (a square). */
  side: number;
  /** One WebP per size of PHOTO_SIZES, no larger than `side`. */
  renditions: Record<PhotoSize, Uint8Array>;
}

/** The orientations (EXIF 5–8) that swap width and height once the image is turned upright. */
const SWAPS = new Set([5, 6, 7, 8]);

/**
 * The upload as it is stored: sniffed, decoded under the pixel limit, turned upright, cropped to
 * the chosen square (`crop`, shares of the upright photo; the centred square without one) and encoded as WebP at each size, without any metadata. Throws PhotoRefused.
 */
export async function renderProfilePhoto(bytes: Uint8Array, crop: PhotoCrop | null = null): Promise<RenderedPhoto> {
  const mime = sniffMime(bytes);
  if (mime === null || mime === 'application/pdf') throw new PhotoRefused('not_image');
  const open = () => sharp(bytes, { failOn: 'error', limitInputPixels: MAX_IMAGE_PIXELS, animated: false });
  let width: number;
  let height: number;
  try {
    const meta = await open().metadata();
    if (!meta.width || !meta.height) throw new PhotoRefused('unreadable');
    if (meta.width * meta.height > MAX_IMAGE_PIXELS) throw new PhotoRefused('too_large');
    const swap = SWAPS.has(meta.orientation ?? 1);
    width = swap ? meta.height : meta.width;
    height = swap ? meta.width : meta.height;
  } catch (error) {
    throw refusal(error);
  }
  if (Math.min(width, height) < PHOTO_MIN_SIDE) throw new PhotoRefused('too_small');
  const square = cropRect(crop ?? centredCrop(width, height), width, height);
  const largest = PHOTO_SIZES[PHOTO_SIZES.length - 1]!;
  const side = Math.min(square.side, largest);
  const renditions = {} as Record<PhotoSize, Uint8Array>;
  try {
    for (const size of PHOTO_SIZES) {
      const target = Math.min(size, side);
      const out = await open()
        // Upright first, then the square: the order of the calls is the order of the work.
        .rotate()
        .extract({ left: square.left, top: square.top, width: square.side, height: square.side })
        .resize(target, target, { fit: 'fill' })
        .toColourspace('srgb')
        .webp({ quality: 82, effort: 4 })
        .toBuffer();
      renditions[size] = new Uint8Array(out);
    }
  } catch (error) {
    throw refusal(error);
  }
  return { side, renditions };
}

/** M16: the whole photo, upright, for the gallery's viewer. */
export interface FullRendition {
  bytes: Uint8Array;
  width: number;
  height: number;
}

/** M16: a gallery or room photo: the squares of a profile photo and the whole photo (`full`). */
export interface RenderedGalleryPhoto extends RenderedPhoto {
  full: FullRendition;
}

/** The upright size of an upload, refused when it is not an image or over the pixel limit. */
async function uprightSize(bytes: Uint8Array): Promise<{ width: number; height: number }> {
  const mime = sniffMime(bytes);
  if (mime === null || mime === 'application/pdf') throw new PhotoRefused('not_image');
  try {
    const meta = await openImage(bytes).metadata();
    if (!meta.width || !meta.height) throw new PhotoRefused('unreadable');
    if (meta.width * meta.height > MAX_IMAGE_PIXELS) throw new PhotoRefused('too_large');
    const swap = SWAPS.has(meta.orientation ?? 1);
    return { width: swap ? meta.height : meta.width, height: swap ? meta.width : meta.height };
  } catch (error) {
    throw refusal(error);
  }
}

const openImage = (bytes: Uint8Array) => sharp(bytes, { failOn: 'error', limitInputPixels: MAX_IMAGE_PIXELS, animated: false });

/** The whole photo's encodings, tried in turn until one fits PHOTO_RENDITION_MAX_BYTES: [WebP quality, share of the side]. */
const FULL_ENCODINGS: readonly (readonly [number, number])[] = [
  [82, 1],
  [70, 1],
  [60, 1],
  [60, 0.75],
  [50, 0.5],
];

/**
 * M16 (docs/adr/0019-galleries.md): a photo of a person's gallery or of a school's training room:
 * the squares of renderProfilePhoto (of `crop`, or centred) (so any gallery photo can become the profile photo and
 * the grid shows squares), and the whole photo, upright, at most PHOTO_FULL_MAX_SIDE on its longer
 * side and never enlarged, for the viewer. Every rendition is encoded again as WebP; sharp copies
 * no metadata, so no EXIF (and no GPS position), XMP, IPTC or ICC survives in any of them.
 */
export async function renderGalleryPhoto(bytes: Uint8Array, crop: PhotoCrop | null = null): Promise<RenderedGalleryPhoto> {
  const squares = await renderProfilePhoto(bytes, crop);
  const { width, height } = await uprightSize(bytes);
  const scale = Math.min(1, PHOTO_FULL_MAX_SIDE / Math.max(width, height));
  try {
    // The routes send no rendition over PHOTO_RENDITION_MAX_BYTES: a detailed photo is encoded
    // again at a lower quality, and then smaller, until it fits (code review: a whole photo over
    // the limit was stored and then never served).
    for (const [quality, shrink] of FULL_ENCODINGS) {
      const side = scale * shrink;
      const target = { width: Math.max(1, Math.round(width * side)), height: Math.max(1, Math.round(height * side)) };
      const out = await openImage(bytes)
        .rotate()
        .resize(target.width, target.height, { fit: 'fill' })
        .toColourspace('srgb')
        .webp({ quality, effort: 4 })
        .toBuffer({ resolveWithObject: true });
      if (out.data.byteLength <= PHOTO_RENDITION_MAX_BYTES) {
        return { ...squares, full: { bytes: new Uint8Array(out.data), width: out.info.width, height: out.info.height } };
      }
    }
  } catch (error) {
    throw refusal(error);
  }
  throw new PhotoRefused('too_large');
}

/**
 * M16: a school's logo, whole (never cropped: a wide logo keeps its ends), centred on a
 * transparent square at 96 and 512 px (no larger than its longer side, never enlarged). Its longer
 * side must be at least PHOTO_MIN_SIDE. Encoded again as WebP with alpha, without any metadata.
 */
export async function renderSchoolLogo(bytes: Uint8Array): Promise<RenderedPhoto> {
  const { width, height } = await uprightSize(bytes);
  const longer = Math.max(width, height);
  if (longer < PHOTO_MIN_SIDE) throw new PhotoRefused('too_small');
  const largest = PHOTO_SIZES[PHOTO_SIZES.length - 1]!;
  const side = Math.min(longer, largest);
  const renditions = {} as Record<PhotoSize, Uint8Array>;
  try {
    for (const size of PHOTO_SIZES) {
      const target = Math.min(size, side);
      const out = await openImage(bytes)
        .rotate()
        .resize(target, target, { fit: 'contain', position: 'centre', background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .toColourspace('srgb')
        .webp({ quality: 86, effort: 4, alphaQuality: 100 })
        .toBuffer();
      renditions[size] = new Uint8Array(out);
    }
  } catch (error) {
    throw refusal(error);
  }
  return { side, renditions };
}

/** ADR 0102: the size of a stored video thumbnail (16:9). */
export const VIDEO_THUMBNAIL_WIDTH = 640;
export const VIDEO_THUMBNAIL_HEIGHT = 360;

/**
 * ADR 0102: a video's thumbnail as it is stored: the provider's picture, sniffed and decoded under
 * the pixel limit, cut to 16:9 from its centre (YouTube's 4:3 pictures lose their black bands) and
 * encoded again as one WebP of 640 × 360, without any metadata. Throws PhotoRefused.
 */
export async function renderVideoThumbnail(bytes: Uint8Array): Promise<Uint8Array> {
  const { width } = await uprightSize(bytes);
  if (width < 320) throw new PhotoRefused('too_small');
  try {
    const out = await openImage(bytes)
      .rotate()
      .resize(VIDEO_THUMBNAIL_WIDTH, VIDEO_THUMBNAIL_HEIGHT, { fit: 'cover', position: 'centre' })
      .toColourspace('srgb')
      .webp({ quality: 82, effort: 4 })
      .toBuffer();
    return new Uint8Array(out);
  } catch (error) {
    throw refusal(error);
  }
}

function refusal(error: unknown): PhotoRefused {
  if (error instanceof PhotoRefused) return error;
  if (error instanceof ImageRefused) return new PhotoRefused(error.reason);
  const message = error instanceof Error ? error.message : '';
  return new PhotoRefused(/pixel limit/i.test(message) ? 'too_large' : 'unreadable');
}

/**
 * M14 (D20): a clearly fictional, generated portrait for the demo data: an abstract ink-brush
 * composition of circles and strokes on paper, from a seed, drawn as SVG and rasterised by sharp.
 * Never a face, never a photograph, nothing downloaded.
 */
export async function demoPortrait(seed: number): Promise<Uint8Array> {
  let state = seed >>> 0 || 1;
  const next = () => {
    // xorshift32: deterministic, so two seeds give the same images on every run.
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
  const papers = ['#efe6d2', '#e7dcc4', '#f2ecdf', '#e9e1cf'];
  const inks = ['#1f1b16', '#3b2f25', '#7a2418', '#2a3a3a'];
  const paper = papers[Math.floor(next() * papers.length)]!;
  const ink = inks[Math.floor(next() * inks.length)]!;
  const accent = '#a3281a';
  const shapes: string[] = [];
  // An ensō: an open brush circle.
  const r = 150 + next() * 40;
  const start = next() * Math.PI * 2;
  const sweep = Math.PI * (1.55 + next() * 0.3);
  const point = (a: number) => `${(256 + r * Math.cos(a)).toFixed(1)} ${(256 + r * Math.sin(a)).toFixed(1)}`;
  shapes.push(
    `<path d="M ${point(start)} A ${r.toFixed(1)} ${r.toFixed(1)} 0 1 1 ${point(start + sweep)}" fill="none" stroke="${ink}" stroke-width="${(26 + next() * 14).toFixed(1)}" stroke-linecap="round" opacity="0.92"/>`,
  );
  // A few strokes across it.
  const strokes = 2 + Math.floor(next() * 3);
  for (let i = 0; i < strokes; i++) {
    const y = 140 + next() * 240;
    const x1 = 90 + next() * 80;
    const x2 = 340 + next() * 80;
    shapes.push(
      `<path d="M ${x1.toFixed(1)} ${y.toFixed(1)} Q 256 ${(y + (next() - 0.5) * 120).toFixed(1)} ${x2.toFixed(1)} ${(y + (next() - 0.5) * 40).toFixed(1)}" fill="none" stroke="${ink}" stroke-width="${(6 + next() * 10).toFixed(1)}" stroke-linecap="round" opacity="0.75"/>`,
    );
  }
  // A seal in the corner.
  shapes.push(`<rect x="${(372 + next() * 40).toFixed(1)}" y="${(372 + next() * 40).toFixed(1)}" width="56" height="56" rx="6" fill="${accent}" opacity="0.9"/>`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect width="512" height="512" fill="${paper}"/>${shapes.join('')}</svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

/** xorshift32 from a seed: the same seed gives the same images on every run. */
function seeded(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
}

/**
 * M16 (D20): a clearly fictional, generated "training room" for the demo schools and galleries: a
 * wide abstract of floorboards, a wooden dummy's silhouette as plain bars and window light, drawn
 * as SVG and rasterised by sharp. Never a photograph, never a real place, nothing downloaded.
 */
export async function demoRoom(seed: number, width = 1200, height = 800): Promise<Uint8Array> {
  const next = seeded(seed);
  const walls = ['#e9e1cf', '#e2d6bd', '#ece4d4'];
  const floors = ['#8a6a4a', '#7a5c40', '#94744f'];
  const wall = walls[Math.floor(next() * walls.length)]!;
  const floor = floors[Math.floor(next() * floors.length)]!;
  const horizon = Math.round(height * (0.55 + next() * 0.1));
  const shapes: string[] = [`<rect width="${width}" height="${height}" fill="${wall}"/>`, `<rect y="${horizon}" width="${width}" height="${height - horizon}" fill="${floor}"/>`];
  for (let x = 0; x < width; x += 60 + Math.floor(next() * 30)) {
    shapes.push(`<line x1="${x}" y1="${horizon}" x2="${x - 120}" y2="${height}" stroke="#2a2018" stroke-opacity="0.25" stroke-width="3"/>`);
  }
  const windows = 1 + Math.floor(next() * 3);
  for (let i = 0; i < windows; i++) {
    const wx = Math.round(width * (0.1 + i * 0.3 + next() * 0.05));
    shapes.push(`<rect x="${wx}" y="${Math.round(height * 0.12)}" width="${Math.round(width * 0.16)}" height="${Math.round(height * 0.28)}" fill="#fbf8f0" stroke="#3b2f25" stroke-width="6"/>`);
  }
  const dx = Math.round(width * (0.55 + next() * 0.2));
  shapes.push(`<rect x="${dx}" y="${horizon - 260}" width="34" height="300" rx="10" fill="#3b2f25"/>`);
  shapes.push(`<rect x="${dx - 50}" y="${horizon - 200}" width="134" height="14" rx="6" fill="#3b2f25"/>`);
  shapes.push(`<rect x="${dx - 30}" y="${horizon - 140}" width="94" height="14" rx="6" fill="#3b2f25"/>`);
  shapes.push(`<rect x="${width - 120}" y="${height - 120}" width="72" height="72" rx="8" fill="#a3281a" opacity="0.9"/>`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${shapes.join('')}</svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

/**
 * M19 (D20): a generated, fictional scanned certificate: a bordered paper sheet in landscape, bars
 * in place of lines of text (no words, no names) and a red seal. Never a real document.
 */
export async function demoCertificate(seed: number, width = 1400, height = 1000): Promise<Uint8Array> {
  const next = seeded(seed);
  const paper = ['#f6f0e1', '#f3ead6', '#f8f3e8'][Math.floor(next() * 3)]!;
  const ink = ['#1f1b16', '#2a3a3a', '#3b2f25'][Math.floor(next() * 3)]!;
  const parts = [
    `<rect width="${width}" height="${height}" fill="#d9d2c3"/>`,
    `<rect x="40" y="40" width="${width - 80}" height="${height - 80}" fill="${paper}"/>`,
    `<rect x="80" y="80" width="${width - 160}" height="${height - 160}" fill="none" stroke="${ink}" stroke-width="10"/>`,
    `<rect x="100" y="100" width="${width - 200}" height="${height - 200}" fill="none" stroke="${ink}" stroke-width="3"/>`,
    `<rect x="${width / 2 - 260}" y="190" width="520" height="44" rx="8" fill="${ink}"/>`,
  ];
  for (let i = 0; i < 5; i++) {
    const w = Math.round(500 + next() * 400);
    parts.push(`<rect x="${Math.round(width / 2 - w / 2)}" y="${330 + i * 70}" width="${w}" height="18" rx="6" fill="${ink}" opacity="0.55"/>`);
  }
  parts.push(`<rect x="200" y="${height - 230}" width="300" height="6" fill="${ink}"/>`);
  parts.push(`<circle cx="${width - 300}" cy="${height - 250}" r="86" fill="#a3281a" opacity="0.92"/>`);
  parts.push(`<rect x="${width - 340}" y="${height - 290}" width="80" height="80" rx="6" fill="none" stroke="${paper}" stroke-width="8"/>`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join('')}</svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

/** M16 (D20): a generated, fictional school logo: a red seal with a ring and bars, wider than high. */
export async function demoLogo(seed: number): Promise<Uint8Array> {
  const next = seeded(seed);
  const ink = ['#1f1b16', '#7a2418', '#2a3a3a'][Math.floor(next() * 3)]!;
  const bars = 2 + Math.floor(next() * 3);
  const parts = [`<circle cx="160" cy="160" r="120" fill="none" stroke="${ink}" stroke-width="22"/>`, `<rect x="110" y="110" width="100" height="100" rx="10" fill="#a3281a"/>`];
  for (let i = 0; i < bars; i++) parts.push(`<rect x="330" y="${90 + i * 50}" width="${220 + Math.round(next() * 120)}" height="26" rx="6" fill="${ink}"/>`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="320" viewBox="0 0 720 320">${parts.join('')}</svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}
