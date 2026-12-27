// The year, the place and the people of a photo of the archive (tester feedback 2026-12-27, owner
// decisions the same day, docs/adr/0104-library-authors-photo-details.md), beside its caption.
//
//   archiveEditor.photo              one photo with its details, for its page in the control panel
//   archiveEditor.updatePhoto        the caption, the year and the place
//   archiveEditor.namePhotoPerson    name a person in the photo (any record; at most PHOTO_PEOPLE_MAX)
//   archiveEditor.unnamePhotoPerson  take a name off the photo
//
// Who: an archivist or an administrator with a verified second factor, for a photo of a record no
// account owns (the rule of archive-media.ts). Naming a living person needs no consent (owner decision
// 2026-12-27); it changes nothing about who sees their profile: the public gallery names only people
// v_public_person shows (gallery.ts). Audit rows carry ids and which fields changed, never a name, a
// caption or a place.

import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import * as z from 'zod';

import { writeAudit } from '../audit';
import type { Principal } from '../auth/principal';
import { invalidatePublic, personTag } from '../cache';
import { getDb } from '../db';
import { person, personPhoto, personPhotoPerson } from '../db/schema';
import { GALLERY_PHOTO_STATUSES, PHOTO_CAPTION_MAX, PHOTO_PEOPLE_MAX, PHOTO_PLACE_MAX, PHOTO_YEAR_MIN } from '../db/schema/common';
import type { Executor } from '../entitlements/access';
import { type ArchiveRecordRef, refsOf, requireArchiveEditor } from './archive-editor';
import type { RequestMeta } from './context';
import { ServiceError } from './errors';
import { photoUrl } from './photo-refs';

/** The limits the form shows. */
export { PHOTO_CAPTION_MAX, PHOTO_PEOPLE_MAX, PHOTO_PLACE_MAX, PHOTO_YEAR_MIN };

const CHECK = 'Check the highlighted fields.';
export const NO_ARCHIVE_PHOTO = 'No such photo of this record.';
const MEMBER_RECORD = 'This is a member’s own record. Only its owner changes its photos.';
const NO_PERSON = 'No such record.';
const YEAR_MESSAGE = `Enter a year from ${PHOTO_YEAR_MIN} up to this year, or leave it empty.`;
const FULL = `A photo names at most ${PHOTO_PEOPLE_MAX} people.`;

const photoId = z.uuid({ error: NO_ARCHIVE_PHOTO });
export const archivePhotoInput = z.object({ photoId });
export const archiveUpdatePhotoInput = z.object({
  photoId,
  caption: z.string().max(PHOTO_CAPTION_MAX * 4).nullish(),
  takenYear: z.union([z.string().max(20), z.number()]).nullish(),
  takenPlace: z.string().max(PHOTO_PLACE_MAX * 4).nullish(),
});
export const archivePhotoPersonInput = z.object({ photoId, personId: z.uuid({ error: NO_PERSON }) });

export interface ArchivePhotoView {
  id: string;
  large: string;
  full: string;
  width: number;
  height: number;
  caption: string | null;
  takenYear: number | null;
  takenPlace: string | null;
  /** The record the photo is on. */
  record: ArchiveRecordRef;
  /** Everyone named in it, in that order; one who is not `shown` is not on the public page. */
  people: ArchiveRecordRef[];
  editable: boolean;
  refusal: string | null;
}

const oneLine = (value: string | null | undefined) => (value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();

async function photoRow(db: Executor, id: string, lock = false) {
  const query = db
    .select({
      id: personPhoto.id,
      personId: personPhoto.personId,
      sha256: personPhoto.sha256,
      width: personPhoto.width,
      fullWidth: personPhoto.fullWidth,
      fullHeight: personPhoto.fullHeight,
      caption: personPhoto.caption,
      takenYear: personPhoto.takenYear,
      takenPlace: personPhoto.takenPlace,
      stewardship: person.stewardship,
      claimedBy: person.claimedByUserId,
    })
    .from(personPhoto)
    .innerJoin(person, and(eq(person.id, personPhoto.personId), isNull(person.deletedAt)))
    .where(and(eq(personPhoto.id, id), inArray(personPhoto.status, [...GALLERY_PHOTO_STATUSES])));
  const [row] = lock ? await query.for('update') : await query;
  if (!row) throw new ServiceError('NOT_FOUND', NO_ARCHIVE_PHOTO);
  return row;
}

const kept = (row: { stewardship: string; claimedBy: string | null }) => row.stewardship !== 'self' && row.claimedBy === null;

/** The photo and its record, locked, when the archive keeps the record. */
async function lockPhoto(tx: Executor, id: string) {
  const row = await photoRow(tx, id, true);
  if (!kept(row)) throw new ServiceError('FORBIDDEN', MEMBER_RECORD);
  return row;
}

/** archiveEditor.photo */
export async function archivePhoto(principal: Principal | null, raw: z.input<typeof archivePhotoInput>): Promise<ArchivePhotoView> {
  requireArchiveEditor(principal);
  const parsed = archivePhotoInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError('NOT_FOUND', NO_ARCHIVE_PHOTO);
  const db = getDb();
  const row = await photoRow(db, parsed.data.photoId);
  const named = await db
    .select({ personId: personPhotoPerson.personId })
    .from(personPhotoPerson)
    .where(eq(personPhotoPerson.photoId, row.id))
    .orderBy(asc(personPhotoPerson.createdAt), asc(personPhotoPerson.id));
  const refs = await refsOf(db, [row.personId, ...named.map((n) => n.personId)]);
  return {
    id: row.id,
    large: photoUrl(row.id, row.sha256, 512),
    full: photoUrl(row.id, row.sha256, 'full'),
    width: row.fullWidth ?? row.width,
    height: row.fullHeight ?? row.width,
    caption: row.caption,
    takenYear: row.takenYear,
    takenPlace: row.takenPlace,
    record: refs.get(row.personId)!,
    people: named.flatMap((n) => refs.get(n.personId) ?? []),
    editable: kept(row),
    refusal: kept(row) ? null : MEMBER_RECORD,
  };
}

/** archiveEditor.updatePhoto: every field as given; an empty one is cleared. */
export async function updateArchivePhoto(principal: Principal | null, raw: z.input<typeof archiveUpdatePhotoInput>, meta: RequestMeta): Promise<{ photoId: string; changed: boolean }> {
  const p = requireArchiveEditor(principal);
  const parsed = archiveUpdatePhotoInput.safeParse(raw);
  if (!parsed.success) {
    if (parsed.error.issues.some((i) => i.path[0] === 'photoId')) throw new ServiceError('NOT_FOUND', NO_ARCHIVE_PHOTO);
    throw new ServiceError('BAD_REQUEST', CHECK, { form: CHECK });
  }
  const fields: Record<string, string> = {};
  const caption = oneLine(parsed.data.caption) || null;
  if (caption && caption.length > PHOTO_CAPTION_MAX) fields.caption = `At most ${PHOTO_CAPTION_MAX} characters.`;
  const takenPlace = oneLine(parsed.data.takenPlace) || null;
  if (takenPlace && takenPlace.length > PHOTO_PLACE_MAX) fields.takenPlace = `At most ${PHOTO_PLACE_MAX} characters.`;
  const rawYear = oneLine(parsed.data.takenYear === null || parsed.data.takenYear === undefined ? '' : String(parsed.data.takenYear));
  const takenYear = rawYear === '' ? null : /^[0-9]{4}$/.test(rawYear) ? Number(rawYear) : NaN;
  if (takenYear !== null && !(takenYear >= PHOTO_YEAR_MIN && takenYear <= new Date().getUTCFullYear())) fields.takenYear = YEAR_MESSAGE;
  if (Object.keys(fields).length > 0) throw new ServiceError('BAD_REQUEST', CHECK, fields);
  const next = { caption, takenYear, takenPlace };
  const outcome = await getDb().transaction(async (tx) => {
    const row = await lockPhoto(tx, parsed.data.photoId);
    const changedFields = (Object.keys(next) as (keyof typeof next)[]).filter((k) => row[k] !== next[k]);
    if (changedFields.length === 0) return { personId: row.personId, changed: false };
    await tx.update(personPhoto).set({ ...next, updatedAt: new Date() }).where(eq(personPhoto.id, row.id));
    await writeAudit(tx, {
      action: 'gallery.details',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      subjectType: 'person',
      subjectId: row.personId,
      after: { photoId: row.id, fields: changedFields },
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
    });
    return { personId: row.personId, changed: true };
  });
  if (outcome.changed) invalidatePublic([personTag(outcome.personId)], 'procedure');
  return { photoId: parsed.data.photoId, changed: outcome.changed };
}

/** archiveEditor.namePhotoPerson: naming someone already named changes nothing. */
export async function nameArchivePhotoPerson(principal: Principal | null, raw: z.input<typeof archivePhotoPersonInput>, meta: RequestMeta): Promise<{ photoId: string; changed: boolean }> {
  const p = requireArchiveEditor(principal);
  const parsed = archivePhotoPersonInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError('NOT_FOUND', parsed.error.issues.some((i) => i.path[0] === 'photoId') ? NO_ARCHIVE_PHOTO : NO_PERSON);
  const outcome = await getDb().transaction(async (tx) => {
    const row = await lockPhoto(tx, parsed.data.photoId);
    const [who] = await tx.select({ id: person.id }).from(person).where(and(eq(person.id, parsed.data.personId), isNull(person.deletedAt)));
    if (!who) throw new ServiceError('NOT_FOUND', NO_PERSON);
    const named = await tx.select({ personId: personPhotoPerson.personId }).from(personPhotoPerson).where(eq(personPhotoPerson.photoId, row.id));
    if (named.some((n) => n.personId === who.id)) return { personId: row.personId, changed: false };
    if (named.length >= PHOTO_PEOPLE_MAX) throw new ServiceError('CONFLICT', FULL, { form: FULL });
    await tx.insert(personPhotoPerson).values({ photoId: row.id, personId: who.id, addedByUserId: p.user.id });
    await writeAudit(tx, {
      action: 'gallery.person_add',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      subjectType: 'person',
      subjectId: row.personId,
      after: { photoId: row.id, personId: who.id },
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
    });
    return { personId: row.personId, changed: true };
  });
  if (outcome.changed) invalidatePublic([personTag(outcome.personId)], 'procedure');
  return { photoId: parsed.data.photoId, changed: outcome.changed };
}

/** archiveEditor.unnamePhotoPerson */
export async function unnameArchivePhotoPerson(principal: Principal | null, raw: z.input<typeof archivePhotoPersonInput>, meta: RequestMeta): Promise<{ photoId: string; changed: boolean }> {
  const p = requireArchiveEditor(principal);
  const parsed = archivePhotoPersonInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError('NOT_FOUND', parsed.error.issues.some((i) => i.path[0] === 'photoId') ? NO_ARCHIVE_PHOTO : NO_PERSON);
  const outcome = await getDb().transaction(async (tx) => {
    const row = await lockPhoto(tx, parsed.data.photoId);
    const gone = await tx
      .delete(personPhotoPerson)
      .where(and(eq(personPhotoPerson.photoId, row.id), eq(personPhotoPerson.personId, parsed.data.personId)))
      .returning({ id: personPhotoPerson.id });
    if (gone.length === 0) return { personId: row.personId, changed: false };
    await writeAudit(tx, {
      action: 'gallery.person_remove',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      subjectType: 'person',
      subjectId: row.personId,
      before: { photoId: row.id, personId: parsed.data.personId },
      after: null,
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
    });
    return { personId: row.personId, changed: true };
  });
  if (outcome.changed) invalidatePublic([personTag(outcome.personId)], 'procedure');
  return { photoId: parsed.data.photoId, changed: outcome.changed };
}

/** For a merge of two archive records (archive-merge.ts): photos naming `fromId` name `intoId`; one naming both keeps one name. */
export async function movePhotoNamings(tx: Executor, fromId: string, intoId: string): Promise<void> {
  await tx.execute(sql`
    DELETE FROM person_photo_person a USING person_photo_person b
     WHERE a.person_id = ${fromId}::uuid AND b.person_id = ${intoId}::uuid AND b.photo_id = a.photo_id`);
  await tx.update(personPhotoPerson).set({ personId: intoId, updatedAt: new Date() }).where(eq(personPhotoPerson.personId, fromId));
}
