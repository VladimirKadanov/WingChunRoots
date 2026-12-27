// Gallery DTOs (milestone M16; docs/adr/0019-galleries.md): the photos of a person's gallery and
// of a school (its logo and its room photos), as the app's own addresses, never a storage key, an
// uploader, a file name or anything of the original file. The public ones pass through these
// schemas (which drop every other field) before they leave a service or enter 'use cache'.

import * as z from 'zod';

/**
 * One photo of a gallery: the 96 px and 512 px squares (the grid), the whole photo (`full`, the
 * viewer; the 512 px square for a photo stored before M16) with its size, and the owner's caption.
 */
export const galleryPhotoSchema = z.object({
  id: z.uuid(),
  small: z.string(),
  large: z.string(),
  full: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  caption: z.string().nullable(),
});
export type GalleryPhotoDto = z.infer<typeof galleryPhotoSchema>;

/**
 * ADR 0104: when and where a photo was taken and the public people in it (address and Latin name
 * only; someone who is not public is never among them).
 */
export const photoDetailsSchema = z.object({
  takenYear: z.number().int().nullable(),
  takenPlace: z.string().nullable(),
  people: z.array(z.object({ slug: z.string(), displayName: z.string() })),
});
export type PhotoDetailsDto = z.infer<typeof photoDetailsSchema>;

/**
 * A photo of a person's gallery: also whether it is the profile photo, and (ADR 0103) the part of
 * the whole photo its squares show, as shares of it; null for the centred square; and its details (ADR 0104).
 */
export const personGalleryPhotoSchema = galleryPhotoSchema.extend({
  isProfile: z.boolean(),
  crop: z.object({ x: z.number(), y: z.number(), size: z.number() }).nullable(),
  ...photoDetailsSchema.shape,
});
export type PersonGalleryPhotoDto = z.infer<typeof personGalleryPhotoSchema>;

/** A school's logo: the 96 px and 512 px squares (the whole logo on a transparent ground). */
export const schoolLogoSchema = z.object({ id: z.uuid(), small: z.string(), large: z.string() });
export type SchoolLogoDto = z.infer<typeof schoolLogoSchema>;

/**
 * ADR 0052: a banner of a school or an organization: the whole image (`full`, at most
 * PHOTO_FULL_MAX_SIDE, without metadata) with its size, which a page crops to its frame, and the
 * centred square (`large`) for a small card.
 */
export const bannerSchema = z.object({ id: z.uuid(), large: z.string(), full: z.string(), width: z.number().int(), height: z.number().int() });
export type BannerDto = z.infer<typeof bannerSchema>;

/** The public part of a person's gallery (what every viewer of a public person sees). */
export const publicGallerySchema = z.object({
  personId: z.uuid(),
  slug: z.string(),
  /** The Latin display name: the alt text of a photo without a caption. */
  displayName: z.string(),
  photos: z.array(personGalleryPhotoSchema),
});
export type PublicGalleryDto = z.infer<typeof publicGallerySchema>;

export function toPublicGallery(value: PublicGalleryDto): PublicGalleryDto {
  return publicGallerySchema.parse(value);
}
