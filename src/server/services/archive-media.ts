// Photos and videos of a record kept by the archive (owner feedback 2026-12-11, docs/adr/0092-archive-records-public.md).
// A historical teacher has no account, so nobody could put a photo or a video on their profile: the
// member's own tools (photos.ts, gallery.ts, videos.ts) are for the account whose own person it is,
// and a plan decides how many. Here the archivists and administrators who keep the archive do it
// for a record without an owner, with no plan and no quota beyond the fixed caps below.
//
//   archiveEditor.media            the record's gallery (the profile photo is one of its photos) and videos
//   archiveEditor.addPhoto         one photo (multipart `file`, optional `caption`), processed as every photo
//   archiveEditor.setProfilePhoto  which photo of the gallery is the profile photo
//   archiveEditor.setVideos        the videos, in order (a title and a YouTube or Vimeo address each)
//   archiveEditor.photo …          (archive-photo-details.ts, ADR 0104) the year, the place and the people of a photo
//   gallery.remove                 (existing) staff remove a photo with a reason
//
// Who: an archivist or an administrator with a verified second factor (ARCHIVE_EDITOR_ROLES), and
// only for a record no account owns (stewardship platform or unclaimed, no claimed_by_user_id). A
// member's own record is changed by its owner. Every change is audited with ids, sizes and hashes,
// never a name, a caption, a title or a storage key (CLAUDE.md §6). The upload is the M14/M16
// processing (src/server/storage/photo.ts): type by magic bytes, metadata dropped, WebP renditions.

import { and, eq, isNull } from 'drizzle-orm';
import * as z from 'zod';

import { writeAudit } from '../audit';
import type { Principal } from '../auth/principal';
import { invalidatePublic, personTag, SCHOOLS_TAG } from '../cache';
import { getDb } from '../db';
import { uuidv7 } from '../db/ids';
import { person, personPhoto, personVideo } from '../db/schema';
import { PHOTO_CAPTION_MAX, PROFILE_VIDEO_TITLE_MAX, PROFILE_VIDEOS_MAX } from '../db/schema/common';
import { SLUG_PATTERN } from '../db/schema/persons';
import type { PersonGalleryPhotoDto } from '../dto/gallery';
import type { Executor } from '../entitlements/access';
import type { Transaction } from '../jobs/outbox';
import { getPhotoStore, newStorageKey, type ObjectStore } from '../storage';
import { PhotoRefused, renderGalleryPhoto } from '../storage/photo';
import { requireArchiveEditor } from './archive-editor';
import type { RequestMeta } from './context';
import { ServiceError } from './errors';
import { galleryPhotoDto, galleryPhotoDtos, galleryRows } from './gallery';
import { enqueue } from '../jobs/outbox';
import { QUEUE } from '../jobs/queues';
import { cropColumns, type CutAgain, deleteFiles, fileBytes, photoCropInput, putRenditions, refusalMessage, sha256, withNewCut } from './photos';
import { cleanVideos, type ProfileVideo, videoPageUrl, videosOf } from './videos';

/** The most photos a record kept by the archive holds (the profile photo among them), as Professional Sifu's allowance. */
export const ARCHIVE_PHOTOS_MAX = 100;

const NO_RECORD = 'No such record.';
const MEMBER_RECORD = 'This is a member’s own record. Only its owner adds photos and videos to it.';
const FULL = `This record has ${ARCHIVE_PHOTOS_MAX} photos already. Remove one first.`;
const NO_PHOTO = 'No such photo of this record.';

export const archiveMediaInput = z.object({
  slug: z.string().min(1).max(120).regex(new RegExp(SLUG_PATTERN), { error: NO_RECORD }),
});

export const archiveAddPhotoInput = z.object({
  personId: z.uuid({ error: NO_RECORD }),
  file: z.file({ error: 'Choose a photo.' }),
  caption: z
    .string()
    .max(PHOTO_CAPTION_MAX * 2, { error: `At most ${PHOTO_CAPTION_MAX} characters.` })
    .nullish(),
  crop: photoCropInput.nullish(),
});

export const archiveSetProfilePhotoInput = z.object({
  personId: z.uuid({ error: NO_RECORD }),
  photoId: z.uuid({ error: 'Choose a photo.' }),
  /** ADR 0103: the part of it to show; the part it shows now without one. */
  crop: photoCropInput.nullish(),
});

export const archiveSetVideosInput = z.object({
  personId: z.uuid({ error: NO_RECORD }),
  videos: z
    .array(z.object({ title: z.string().max(PROFILE_VIDEO_TITLE_MAX * 4), url: z.string().max(1000) }))
    .max(PROFILE_VIDEOS_MAX, { error: `Add at most ${PROFILE_VIDEOS_MAX} videos.` }),
});

export interface ArchiveMediaView {
  personId: string;
  slug: string;
  /** Whether this staff member may change them: a record without an owner, kept by the archive. */
  editable: boolean;
  refusal: string | null;
  photos: PersonGalleryPhotoDto[];
  photoMax: number;
  videos: (ProfileVideo & { url: string })[];
  videoMax: number;
}

interface RecordRow {
  id: string;
  slug: string;
  stewardship: string;
  claimedBy: string | null;
}

async function recordRow(db: Executor, where: ReturnType<typeof eq>, lock = false): Promise<RecordRow | null> {
  const query = db
    .select({ id: person.id, slug: person.slug, stewardship: person.stewardship, claimedBy: person.claimedByUserId })
    .from(person)
    .where(and(where, isNull(person.deletedAt)));
  const [row] = lock ? await query.for('update') : await query;
  return row ?? null;
}

const kept = (row: RecordRow) => row.stewardship !== 'self' && row.claimedBy === null;

/** The record, locked, when the archive keeps it; NOT_FOUND or FORBIDDEN otherwise. */
async function lockKept(tx: Transaction, personId: string): Promise<RecordRow> {
  const row = await recordRow(tx, eq(person.id, personId), true);
  if (!row) throw new ServiceError('NOT_FOUND', NO_RECORD);
  if (!kept(row)) throw new ServiceError('FORBIDDEN', MEMBER_RECORD);
  return row;
}

function changed(personId: string): void {
  invalidatePublic([personTag(personId), SCHOOLS_TAG], 'procedure');
}

/** archiveEditor.media: the record's photos and videos, for the staff who keep the archive. */
export async function archiveMedia(principal: Principal | null, raw: z.input<typeof archiveMediaInput>): Promise<ArchiveMediaView> {
  requireArchiveEditor(principal);
  const parsed = archiveMediaInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError('NOT_FOUND', NO_RECORD);
  const db = getDb();
  const row = await recordRow(db, eq(person.slug, parsed.data.slug));
  if (!row) throw new ServiceError('NOT_FOUND', NO_RECORD);
  const photos = await galleryPhotoDtos(db, await galleryRows(db, row.id));
  const videos = (await videosOf(db, row.id)).map((v) => ({ ...v, url: videoPageUrl(v.provider, v.videoId) }));
  return {
    personId: row.id,
    slug: row.slug,
    editable: kept(row),
    refusal: kept(row) ? null : MEMBER_RECORD,
    photos,
    photoMax: ARCHIVE_PHOTOS_MAX,
    videos,
    videoMax: PROFILE_VIDEOS_MAX,
  };
}

/**
 * archiveEditor.addPhoto: a photo at the end of the record's gallery. The first photo of a record
 * without a profile photo becomes its profile photo.
 */
export async function addArchivePhoto(
  principal: Principal | null,
  raw: z.input<typeof archiveAddPhotoInput>,
  meta: RequestMeta,
  store: ObjectStore = getPhotoStore(),
): Promise<{ personId: string; slug: string; photo: PersonGalleryPhotoDto }> {
  const p = requireArchiveEditor(principal);
  const parsed = archiveAddPhotoInput.safeParse(raw);
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    for (const issue of parsed.error.issues) fields[String(issue.path[0] ?? 'file')] ??= issue.message;
    throw new ServiceError('BAD_REQUEST', 'Choose a photo.', fields);
  }
  const caption = parsed.data.caption?.normalize('NFC').replace(/\s+/g, ' ').trim() || null;
  if (caption && caption.length > PHOTO_CAPTION_MAX) throw new ServiceError('BAD_REQUEST', `At most ${PHOTO_CAPTION_MAX} characters.`, { caption: `At most ${PHOTO_CAPTION_MAX} characters.` });
  // Refused before the file is read: a member's record or no record at all.
  const before = await recordRow(getDb(), eq(person.id, parsed.data.personId));
  if (!before) throw new ServiceError('NOT_FOUND', NO_RECORD);
  if (!kept(before)) throw new ServiceError('FORBIDDEN', MEMBER_RECORD);
  const bytes = await fileBytes(parsed.data.file);
  let rendered: Awaited<ReturnType<typeof renderGalleryPhoto>>;
  try {
    rendered = await renderGalleryPhoto(bytes, parsed.data.crop);
  } catch (error) {
    if (error instanceof PhotoRefused) {
      const { code, message } = refusalMessage(error);
      throw new ServiceError(code, message, { file: message });
    }
    throw error;
  }
  const large = rendered.renditions[512];
  const content = sha256(large);
  const key = newStorageKey('photos');
  const id = uuidv7();
  let added: Awaited<ReturnType<typeof galleryRows>>[number];
  let row: RecordRow;
  try {
    await putRenditions(store, key, rendered);
    ({ row, added } = await getDb().transaction(async (tx) => {
      const locked = await lockKept(tx, parsed.data.personId);
      const rows = await galleryRows(tx, locked.id);
      if (rows.length >= ARCHIVE_PHOTOS_MAX) throw new ServiceError('BAD_REQUEST', FULL, { file: FULL });
      const asProfile = !rows.some((r) => r.status === 'active');
      const position = rows.reduce((max, r) => Math.max(max, r.position), -1) + 1;
      const values = {
        id,
        personId: locked.id,
        storageKey: key,
        sha256: content,
        originalSha256: sha256(bytes),
        width: rendered.side,
        height: rendered.side,
        fullWidth: rendered.full.width,
        fullHeight: rendered.full.height,
        ...cropColumns(parsed.data.crop),
        sizeBytes: large.byteLength,
        caption,
        position,
        status: asProfile ? ('active' as const) : ('gallery' as const),
        uploadedByUserId: p.user.id,
      };
      await tx.insert(personPhoto).values(values);
      if (asProfile) await tx.update(person).set({ photoId: id, updatedAt: new Date() }).where(eq(person.id, locked.id));
      await writeAudit(tx, {
        action: 'gallery.add',
        actorUserId: p.user.id,
        actorRole: p.user.role,
        subjectType: 'person',
        subjectId: locked.id,
        after: { photoId: id, side: rendered.side, sizeBytes: large.byteLength, sha256: content, profile: asProfile, archiveEditor: true },
        requestId: meta.requestId,
        ipHmac: meta.ipHmac,
      });
      return { row: locked, added: { id, sha256: content, width: rendered.side, fullWidth: rendered.full.width, fullHeight: rendered.full.height, caption, takenYear: null, takenPlace: null, status: values.status, position, ...cropColumns(parsed.data.crop) } };
    }));
  } catch (error) {
    await deleteFiles(store, key, id);
    throw error;
  }
  changed(row.id);
  return { personId: row.id, slug: row.slug, photo: galleryPhotoDto(added) };
}

/** archiveEditor.setProfilePhoto: which photo of the record's gallery is its profile photo. */
export async function setArchiveProfilePhoto(principal: Principal | null, raw: z.input<typeof archiveSetProfilePhotoInput>, meta: RequestMeta, store: ObjectStore = getPhotoStore()): Promise<{ personId: string; slug: string; changed: boolean }> {
  const p = requireArchiveEditor(principal);
  const parsed = archiveSetProfilePhotoInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError('NOT_FOUND', NO_PHOTO);
  const choose = async (tx: Transaction, apply?: () => Promise<CutAgain>) => {
    const row = await lockKept(tx, parsed.data.personId);
    const rows = await galleryRows(tx, row.id);
    const target = rows.find((r) => r.id === parsed.data.photoId);
    if (!target) throw new ServiceError('NOT_FOUND', NO_PHOTO);
    const cut = await apply?.();
    if (target.status === 'active' && !cut) return { row, changed: false };
    const previous = rows.find((r) => r.status === 'active');
    const now = new Date();
    // One active photo per person (person_photo_one_active_key): the old one first.
    if (previous && previous.id !== target.id) await tx.update(personPhoto).set({ status: 'gallery', updatedAt: now }).where(eq(personPhoto.id, previous.id));
    await tx.update(personPhoto).set({ status: 'active', updatedAt: now }).where(eq(personPhoto.id, target.id));
    await tx.update(person).set({ photoId: target.id, updatedAt: now }).where(eq(person.id, row.id));
    await writeAudit(tx, {
      action: 'gallery.profile',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      subjectType: 'person',
      subjectId: row.id,
      before: { photoId: previous?.id ?? null },
      after: { photoId: target.id, ...(cut ? { visiblePart: true, sha256: cut.sha256 } : {}), archiveEditor: true },
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
    });
    return { row, changed: true };
  };
  const { personId, photoId, crop } = parsed.data;
  let outcome: { row: RecordRow; changed: boolean };
  if (crop) {
    // Refused before the photo is read: a member's record, no record, or a photo of another record.
    const before = await recordRow(getDb(), eq(person.id, personId));
    if (!before) throw new ServiceError('NOT_FOUND', NO_RECORD);
    if (!kept(before)) throw new ServiceError('FORBIDDEN', MEMBER_RECORD);
    if (!(await galleryRows(getDb(), personId)).some((r) => r.id === photoId)) throw new ServiceError('NOT_FOUND', NO_PHOTO);
    outcome = await withNewCut(photoId, crop, store, choose);
  } else {
    outcome = await getDb().transaction((tx) => choose(tx));
  }
  if (outcome.changed) changed(outcome.row.id);
  return { personId: outcome.row.id, slug: outcome.row.slug, changed: outcome.changed };
}

/** archiveEditor.setVideos: the record's videos, in the order given, replacing the saved ones; an empty list removes them all. */
export async function setArchiveVideos(principal: Principal | null, raw: z.input<typeof archiveSetVideosInput>, meta: RequestMeta): Promise<{ personId: string; slug: string; videos: ProfileVideo[]; changed: boolean }> {
  const p = requireArchiveEditor(principal);
  const parsed = archiveSetVideosInput.safeParse(raw);
  if (!parsed.success) {
    const message = `Add at most ${PROFILE_VIDEOS_MAX} videos.`;
    throw new ServiceError('BAD_REQUEST', message, { videos: message });
  }
  const clean = cleanVideos(parsed.data.videos);
  const outcome = await getDb().transaction(async (tx) => {
    const row = await lockKept(tx, parsed.data.personId);
    const before = await videosOf(tx, row.id);
    const same = before.length === clean.length && before.every((b, i) => b.title === clean[i]!.title && b.provider === clean[i]!.provider && b.videoId === clean[i]!.videoId);
    if (!same) {
      await tx.delete(personVideo).where(eq(personVideo.personId, row.id));
      if (clean.length > 0) await tx.insert(personVideo).values(clean.map((v, position) => ({ personId: row.id, position, title: v.title, provider: v.provider, videoId: v.videoId })));
      await enqueue(tx, QUEUE.videosThumbnails, {});
      await writeAudit(tx, {
        action: 'person.videos',
        actorUserId: p.user.id,
        actorRole: p.user.role,
        requestId: meta.requestId,
        ipHmac: meta.ipHmac,
        subjectType: 'person',
        subjectId: row.id,
        before: { videos: before.length },
        after: { videos: clean.length, archiveEditor: true },
      });
    }
    return { row, changed: !same, videos: await videosOf(tx, row.id) };
  });
  if (outcome.changed) invalidatePublic([personTag(outcome.row.id)], 'procedure');
  return { personId: outcome.row.id, slug: outcome.row.slug, videos: outcome.videos, changed: outcome.changed };
}
