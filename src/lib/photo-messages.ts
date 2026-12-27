// The words of two photo refusals (src/server/services/photos.ts), here so that pages can name them
// without importing a service: the record page gives the panel's Bulgarian for them to its uploader
// (ADR 0092).

export const PHOTO_WRONG_TYPE_MESSAGE = 'The contents of this file are not a JPEG, PNG or WebP image, whatever its name.';

export const photoTooLargeMessage = (mb: number) => `This photo is larger than ${mb} MB. Choose a smaller copy.`;

/** ADR 0102: another change took the photo while its visible part was being saved. */
export const PHOTO_CHANGED_MESSAGE = 'This photo was changed at the same time. Reload the page and try again.';
