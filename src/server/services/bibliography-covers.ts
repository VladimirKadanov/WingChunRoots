// The cover picture of a book or article (owner decision 2026-12-21, docs/adr/0101-bibliography-covers.md).
// A work of the catalogue (ADR 0100) may have one cover, stored like an organization's logo: the
// whole picture, never cropped, on a transparent square at 96 and 512 px, encoded again as WebP
// without any metadata (no EXIF, so no GPS position), in the photo store. Its address carries the
// hash of the 512 px rendition: a new cover gets a new address, so caches never show the old one.
//
// Who may do what (every function checks it itself, whoever calls it):
//   - set and remove: whoever may change the work's details (bibliography.ts canEditWork: the
//     account that entered it while it is on its own profile, or the archive's staff);
//   - remove: also staff with a verified second factor, with a reason (audited; the account that
//     entered the work is told);
//   - read: everyone while the work is not taken down and is on a public profile or listed in the
//     Library by the archive (ADR 0104); otherwise the
//     archive's staff and the account whose own profile it is on. Anyone else gets 404.
//
// Logs and audit rows carry ids, sizes and hashes, never a storage key or a file name.

import { eq, sql } from 'drizzle-orm';
import * as z from 'zod';

import { writeAudit } from '../audit';
import { hasStaff2FA, requireUser } from '../auth/guards';
import type { Principal } from '../auth/principal';
import { invalidatePublic, LIBRARY_TAG, personTag } from '../cache';
import { getDb } from '../db';
import { bibliographyEntry, bibliographyPerson } from '../db/schema';
import type { Executor } from '../entitlements/access';
import { getPhotoStore, newStorageKey, type ObjectStore } from '../storage';
import { PhotoRefused, renderSchoolLogo } from '../storage/photo';
import { readObjectBytes } from '../storage/read';
import { canEditWork, isArchiveEditor, NO_WORK, NOT_EDITABLE, onOwnProfile, REMOVED } from './bibliography';
import type { RequestMeta } from './context';
import { ServiceError } from './errors';
import { notify } from './notify';
import {
  deleteFiles,
  etagMatches,
  fileBytes,
  type OpenPhotoOptions,
  PHOTO_ADDRESS,
  PHOTO_READ_TIMEOUT_MS,
  PHOTO_RENDITION_MAX_BYTES,
  type PhotoFile,
  photoEtag,
  putRenditions,
  refusalMessage,
  renditionFile,
  sha256,
} from './photos';

const REASON_MAX = 1000;
const STAFF_REASON = 'Say why the cover is removed: the reason is kept in the audit log and sent to the account that entered the work.';

/** bibliography.setCover: a cover for a work, replacing the old one (multipart). */
export const setCoverInput = z.object({
  entryId: z.uuid({ error: NO_WORK }),
  file: z.file({ error: 'Choose a picture.' }),
});

/** bibliography.removeCover: a work's cover; staff who could not change the work give a reason. */
export const removeCoverInput = z.object({
  entryId: z.uuid({ error: NO_WORK }),
  reason: z.string().max(REASON_MAX * 4).optional(),
});

interface Work {
  id: string;
  createdBy: string | null;
  removedAt: Date | null;
  coverStorageKey: string | null;
  coverSha256: string | null;
}

async function lockWork(tx: Executor, entryId: string): Promise<Work> {
  const [row] = await tx
    .select({
      id: bibliographyEntry.id,
      createdBy: bibliographyEntry.createdByUserId,
      removedAt: bibliographyEntry.removedAt,
      coverStorageKey: bibliographyEntry.coverStorageKey,
      coverSha256: bibliographyEntry.coverSha256,
    })
    .from(bibliographyEntry)
    .where(eq(bibliographyEntry.id, entryId))
    .for('update');
  if (!row) throw new ServiceError('NOT_FOUND', NO_WORK);
  return row;
}

async function mayEdit(tx: Executor, principal: Principal, work: Work): Promise<boolean> {
  return canEditWork(principal, work.createdBy, work.createdBy === principal.user.id && (await onOwnProfile(tx, principal, work.id)));
}

async function tiedPeople(db: Executor, entryId: string): Promise<string[]> {
  const rows = await db.select({ personId: bibliographyPerson.personId }).from(bibliographyPerson).where(eq(bibliographyPerson.entryId, entryId));
  return rows.map((r) => r.personId);
}

/** bibliography.setCover: the picture, whole, on a transparent square; a new one replaces the old one, whose files are deleted. */
export async function setBibliographyCover(
  principal: Principal | null,
  raw: z.input<typeof setCoverInput>,
  meta: RequestMeta,
  store: ObjectStore = getPhotoStore(),
): Promise<{ id: string; replaced: boolean }> {
  const p = requireUser(principal);
  const parsed = setCoverInput.safeParse(raw);
  if (!parsed.success) {
    if (parsed.error.issues.some((i) => i.path[0] === 'entryId')) throw new ServiceError('NOT_FOUND', NO_WORK);
    throw new ServiceError('BAD_REQUEST', 'Choose a picture.', { cover: 'Choose a picture.' });
  }
  const db = getDb();
  // The rights before the file is read and encoded; again under the lock below.
  await db.transaction(async (tx) => {
    const work = await lockWork(tx, parsed.data.entryId);
    if (work.removedAt) throw new ServiceError('CONFLICT', REMOVED, { form: REMOVED });
    if (!(await mayEdit(tx, p, work))) throw new ServiceError('FORBIDDEN', NOT_EDITABLE);
  });
  let bytes: Uint8Array;
  try {
    bytes = await fileBytes(parsed.data.file);
  } catch (error) {
    // fileBytes names the field `file`; the work forms call it `cover`.
    if (error instanceof ServiceError) throw new ServiceError(error.code, error.message, { cover: error.message });
    throw error;
  }
  let rendered: Awaited<ReturnType<typeof renderSchoolLogo>>;
  try {
    rendered = await renderSchoolLogo(bytes);
  } catch (error) {
    if (error instanceof PhotoRefused) {
      const { code, message } = refusalMessage(error);
      throw new ServiceError(code, message, { cover: message });
    }
    throw error;
  }
  const large = rendered.renditions[512];
  const content = sha256(large);
  const key = newStorageKey('photos');
  let outcome: { old: string | null; people: string[] };
  try {
    await putRenditions(store, key, rendered);
    outcome = await db.transaction(async (tx) => {
      const work = await lockWork(tx, parsed.data.entryId);
      if (work.removedAt) throw new ServiceError('CONFLICT', REMOVED, { form: REMOVED });
      if (!(await mayEdit(tx, p, work))) throw new ServiceError('FORBIDDEN', NOT_EDITABLE);
      await tx
        .update(bibliographyEntry)
        .set({ coverStorageKey: key, coverSha256: content, coverSide: rendered.side, updatedAt: new Date() })
        .where(eq(bibliographyEntry.id, work.id));
      await writeAudit(tx, {
        action: 'bibliography.cover_set',
        actorUserId: p.user.id,
        actorRole: p.user.role,
        requestId: meta.requestId,
        ipHmac: meta.ipHmac,
        subjectType: 'bibliography_entry',
        subjectId: work.id,
        before: work.coverSha256 ? { sha256: work.coverSha256 } : null,
        after: { side: rendered.side, sizeBytes: large.byteLength, sha256: content },
      });
      return { old: work.coverStorageKey, people: await tiedPeople(tx, work.id) };
    });
  } catch (error) {
    await deleteFiles(store, key, parsed.data.entryId);
    throw error;
  }
  if (outcome.old) await deleteFiles(store, outcome.old, parsed.data.entryId);
  invalidatePublic([LIBRARY_TAG, ...outcome.people.map(personTag)], 'procedure');
  return { id: parsed.data.entryId, replaced: outcome.old !== null };
}

/**
 * bibliography.removeCover: by whoever may change the work, or by staff with a verified second
 * factor with a reason (the account that entered the work is told). The work itself stays.
 */
export async function removeBibliographyCover(
  principal: Principal | null,
  raw: z.input<typeof removeCoverInput>,
  meta: RequestMeta,
  store: ObjectStore = getPhotoStore(),
): Promise<{ id: string; removed: boolean }> {
  const p = requireUser(principal);
  const parsed = removeCoverInput.safeParse(raw);
  if (!parsed.success) {
    if (parsed.error.issues.some((i) => i.path[0] === 'entryId')) throw new ServiceError('NOT_FOUND', NO_WORK);
    throw new ServiceError('BAD_REQUEST', `At most ${REASON_MAX} characters.`, { reason: `At most ${REASON_MAX} characters.` });
  }
  const reason = (parsed.data.reason ?? '').normalize('NFC').replace(/\r\n?/g, '\n').trim();
  if (reason.length > REASON_MAX) throw new ServiceError('BAD_REQUEST', `At most ${REASON_MAX} characters.`, { reason: `At most ${REASON_MAX} characters.` });
  const db = getDb();
  const outcome = await db.transaction(async (tx) => {
    const work = await lockWork(tx, parsed.data.entryId);
    const editor = !work.removedAt && (await mayEdit(tx, p, work));
    // Staff moderate with a reason; an editor who gives none removes it as their own change.
    const asStaff = hasStaff2FA(p) && (!editor || reason.length > 0);
    if (!editor && !asStaff) throw new ServiceError('FORBIDDEN', NOT_EDITABLE);
    if (asStaff && reason.length === 0) throw new ServiceError('BAD_REQUEST', STAFF_REASON, { reason: STAFF_REASON });
    if (!work.coverStorageKey) return { old: null, people: [] as string[] };
    await tx.update(bibliographyEntry).set({ coverStorageKey: null, coverSha256: null, coverSide: null, updatedAt: new Date() }).where(eq(bibliographyEntry.id, work.id));
    await writeAudit(tx, {
      action: 'bibliography.cover_remove',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
      subjectType: 'bibliography_entry',
      subjectId: work.id,
      before: { sha256: work.coverSha256 },
      after: { by: asStaff ? 'staff' : 'editor' },
      reason: asStaff ? reason : null,
    });
    if (asStaff && work.createdBy && work.createdBy !== p.user.id) {
      await notify(tx, work.createdBy, 'content.removed', { content: 'bibliography_cover', reason }, { key: `content.removed:bibliography_cover:${work.id}:${work.coverSha256}` });
    }
    return { old: work.coverStorageKey, people: await tiedPeople(tx, work.id) };
  });
  if (outcome.old) {
    await deleteFiles(store, outcome.old, parsed.data.entryId);
    invalidatePublic([LIBRARY_TAG, ...outcome.people.map(personTag)], 'procedure');
  }
  return { id: parsed.data.entryId, removed: outcome.old !== null };
}

/**
 * One rendition for GET /api/bibliography-covers/<id>/<hash>/<size>.webp (`id` is the work's):
 * the cover of a work not taken down, for everyone while it is on a public profile, and otherwise
 * for the archive's staff and the account whose own profile it is on. null (404) for everything
 * else, one answer for all. The read rules of openPhoto (photos.ts).
 */
export async function openBibliographyCover(
  principal: Principal | null,
  address: { id: string; hash: string; file: string },
  store: ObjectStore = getPhotoStore(),
  options: OpenPhotoOptions = {},
): Promise<PhotoFile | null> {
  if (!PHOTO_ADDRESS.id.safeParse(address.id).success || !PHOTO_ADDRESS.hash.safeParse(address.hash).success || !PHOTO_ADDRESS.file.safeParse(address.file).success) return null;
  const db = getDb();
  const rows = await db.execute<{ key: string | null; sha: string | null; removed: boolean; public: boolean }>(sql`
    SELECT w.cover_storage_key AS key, w.cover_sha256 AS sha, w.removed_at IS NOT NULL AS removed,
           (w.library_listed OR EXISTS (SELECT 1 FROM bibliography_person t JOIN v_public_person v ON v.id = t.person_id WHERE t.entry_id = w.id)) AS public
      FROM bibliography_entry w WHERE w.id = ${address.id}::uuid`);
  const row = rows.rows[0];
  if (!row || row.removed || !row.key || !row.sha || !row.sha.startsWith(address.hash)) return null;
  if (!row.public) {
    const allowed = principal !== null && (isArchiveEditor(principal) || (await onOwnProfile(db, principal, address.id)));
    if (!allowed) return null;
  }
  if (etagMatches(options.ifNoneMatch, photoEtag(row.sha))) return { notModified: true, sha256: row.sha, public: row.public };
  const bytes = await readObjectBytes(store, renditionFile(row.key, address.file, false), {
    timeoutMs: options.timeoutMs ?? PHOTO_READ_TIMEOUT_MS,
    maxBytes: PHOTO_RENDITION_MAX_BYTES,
    signal: options.signal,
  });
  if (!bytes) return null;
  return { notModified: false, bytes, sha256: row.sha, public: row.public };
}
