'use server';

// The Server Actions of a record's page for the staff who keep the archive (owner feedback
// 2026-12-11, docs/adr/0092-archive-records-public.md): thin wrappers over archiveEditor.publishRecord,
// archiveEditor.addPhoto, archiveEditor.setProfilePhoto, gallery.remove, archiveEditor.setVideos,
// archiveEditor.setRanks (ADR 0094), archiveEditor.endPart (ADR 0095), archiveEditor.setTeacherUnknown (ADR 0098)
// and bibliography.add, .update, .tie and .untie (ADR 0100)
// (src/server/rpc/parity.ts), called in-process with this request's session, so the forms and
// /api/v1 run the same checks. The forms are Server Components: every answer goes back through the
// page (keepFormResult), opened at the form's message or, on success, at the outcome note.

import { randomBytes } from 'node:crypto';

import { headers } from 'next/headers';
import { redirect, unstable_rethrow } from 'next/navigation';

import { addFormId, authorFormId, editFormId, SEARCH_PARAM, tieFormId, untieFormId } from '@/components/bibliography/form-ids';
import { atOutcome } from '@/components/relationships/outcome-id';
import { postedCover, postedWork, workInput } from '@/lib/bibliography-form';
import { textValue } from '@/lib/form-data';
import { type FormState, outcomeTarget } from '@/lib/form-state';
import { getRequestPrincipal } from '@/server/auth/web';
import { keepFormResult } from '@/server/forms/flash';
import { formStateFromFailure, rpcErrorCode } from '@/server/rpc/form';
import { serverClient } from '@/server/rpc/server';
import { RECORD_PART_END_FORM, RECORD_PHOTO_ADD_FORM, RECORD_PHOTO_PROFILE_FORM, RECORD_PHOTO_REMOVE_FORM, RECORD_PUBLISH_FORM, RECORD_RANK_ROWS, RECORD_RANKS_FORM, RECORD_TEACHER_UNKNOWN_FORM, RECORD_VIDEO_ROWS, RECORD_VIDEOS_FORM, RECORD_WORKS_PREFIX } from './form-ids';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9-]{1,120}$/;

const recordPage = (form: FormData) => {
  const slug = textValue(form, 'slug', 120);
  return SLUG.test(slug) ? `/admin/review/records/${slug}` : '/admin/archive/people';
};
const doneAt = (page: string, done: string) => atOutcome(`${page}?done=${done}&n=${randomBytes(6).toString('base64url')}`);
const uuid = (form: FormData, name: string) => {
  const value = textValue(form, name, 40);
  return UUID.test(value) ? value : '';
};

async function client() {
  return serverClient(await headers(), await getRequestPrincipal());
}

/** Runs one call; a refusal goes back to its form on the record's page, a success to the outcome. */
async function run(form: FormData, formName: string, values: Record<string, string>, call: (c: Awaited<ReturnType<typeof client>>) => Promise<string>, keepSearch = false): Promise<never> {
  const page = recordPage(form);
  // A tie found by a catalogue search fails back to the page with that search, where its form is.
  const query = keepSearch ? textValue(form, SEARCH_PARAM, 200) : '';
  const failPage = query && page.startsWith('/admin/review/records/') ? `${page}?${SEARCH_PARAM}=${encodeURIComponent(query)}` : page;
  let done: string;
  try {
    done = await call(await client());
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') redirect(`/sign-in?next=${encodeURIComponent(page)}`);
    if (rpcErrorCode(error) === 'SECOND_FACTOR_REQUIRED') redirect(`/account/security?next=${encodeURIComponent(page)}`);
    const state = formStateFromFailure(error, values);
    return keepFormResult({ form: formName, page: failPage, anchor: outcomeTarget(formName, state, true) }, state);
  }
  redirect(doneAt(page, done));
}

/** "Show on the public pages" (archiveEditor.publishRecord). */
export async function publishRecordAction(_previous: FormState, form: FormData): Promise<void> {
  const reason = textValue(form, 'reason', 4000);
  await run(form, RECORD_PUBLISH_FORM, { reason }, async (c) => {
    const result = await c.archiveEditor.publishRecord({ personId: uuid(form, 'personId'), reason: reason || null });
    return result.changed ? 'published' : 'unchanged';
  });
}

/** "Add the photo" (archiveEditor.addPhoto, multipart). */
export async function addRecordPhotoAction(_previous: FormState, form: FormData): Promise<void> {
  const caption = textValue(form, 'caption', 400);
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) {
    const state: FormState = { status: 'error', message: 'Choose a photo.', fields: { file: 'Choose a photo.' }, values: { caption } };
    await keepFormResult({ form: RECORD_PHOTO_ADD_FORM, page: recordPage(form), anchor: outcomeTarget(RECORD_PHOTO_ADD_FORM, state, true) }, state);
    return;
  }
  await run(form, RECORD_PHOTO_ADD_FORM, { caption }, async (c) => {
    await c.archiveEditor.addPhoto({ personId: uuid(form, 'personId'), file, caption: caption || null });
    return 'photo-added';
  });
}

/** "Use as the profile photo" (archiveEditor.setProfilePhoto). */
export async function setRecordProfilePhotoAction(_previous: FormState, form: FormData): Promise<void> {
  await run(form, RECORD_PHOTO_PROFILE_FORM, {}, async (c) => {
    await c.archiveEditor.setProfilePhoto({ personId: uuid(form, 'personId'), photoId: uuid(form, 'photoId') });
    return 'profile-photo';
  });
}

/** "Remove photo" (gallery.remove, as staff with the reason). */
export async function removeRecordPhotoAction(_previous: FormState, form: FormData): Promise<void> {
  const reason = textValue(form, 'reason', 4000);
  const photoId = uuid(form, 'photoId');
  await run(form, `${RECORD_PHOTO_REMOVE_FORM}-${photoId}`, { reason }, async (c) => {
    await c.gallery.remove({ photoId, reason });
    return 'photo-removed';
  });
}

/** "Save the videos" (archiveEditor.setVideos): the filled rows, in order. */
export async function saveRecordVideosAction(_previous: FormState, form: FormData): Promise<void> {
  const values: Record<string, string> = {};
  const rows: { title: string; url: string; row: number }[] = [];
  for (let i = 0; i < RECORD_VIDEO_ROWS; i++) {
    const title = String(form.get(`videos.${i}.title`) ?? '').slice(0, 400);
    const url = String(form.get(`videos.${i}.url`) ?? '').slice(0, 1000);
    values[`videos.${i}.title`] = title;
    values[`videos.${i}.url`] = url;
    if (title.trim() || url.trim()) rows.push({ title, url, row: i });
  }
  const page = recordPage(form);
  try {
    await (await client()).archiveEditor.setVideos({ personId: uuid(form, 'personId'), videos: rows.map(({ title, url }) => ({ title, url })) });
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') redirect(`/sign-in?next=${encodeURIComponent(page)}`);
    if (rpcErrorCode(error) === 'SECOND_FACTOR_REQUIRED') redirect(`/account/security?next=${encodeURIComponent(page)}`);
    const state = formStateFromFailure(error, values);
    // The service names the rows it was sent; the form names the rows on the page.
    if (state.fields) {
      state.fields = Object.fromEntries(
        Object.entries(state.fields).map(([key, message]) => {
          const match = /^videos\.(\d+)\.(title|url)$/.exec(key);
          const row = match ? rows[Number(match[1])]?.row : undefined;
          return [row === undefined ? key : `videos.${row}.${match![2]}`, message];
        }),
      );
    }
    await keepFormResult({ form: RECORD_VIDEOS_FORM, page, anchor: outcomeTarget(RECORD_VIDEOS_FORM, state, true) }, state);
    return;
  }
  redirect(doneAt(page, 'videos-saved'));
}

/** "End this part" (archiveEditor.endPart, ADR 0095): a part of the system entered by mistake. */
export async function endRecordPartAction(_previous: FormState, form: FormData): Promise<void> {
  const reason = textValue(form, 'reason', 4000);
  const id = uuid(form, 'partId');
  await run(form, `${RECORD_PART_END_FORM}-${id}`, { reason }, async (c) => {
    await c.archiveEditor.endPart({ id, reason });
    return 'part-ended';
  });
}

/**
 * "Save the ranks" (archiveEditor.setRanks, ADR 0094): the rows with a rank, in order. A saved rank
 * whose row is emptied is left out, so the service withdraws it.
 */
export async function saveRecordRanksAction(_previous: FormState, form: FormData): Promise<void> {
  const values: Record<string, string> = {};
  const rows: { id: string | null; rank: string; date: string; description: string; row: number }[] = [];
  for (let i = 0; i < RECORD_RANK_ROWS; i++) {
    const id = uuid(form, `ranks.${i}.id`);
    const rank = String(form.get(`ranks.${i}.rank`) ?? '').slice(0, 480);
    const date = String(form.get(`ranks.${i}.date`) ?? '').slice(0, 40);
    const description = String(form.get(`ranks.${i}.description`) ?? '').slice(0, 2000);
    values[`ranks.${i}.id`] = id;
    values[`ranks.${i}.rank`] = rank;
    values[`ranks.${i}.date`] = date;
    values[`ranks.${i}.description`] = description;
    // A row is kept when it names a rank, or has a date or a description (then the rank is missing).
    if (rank.trim() || date.trim() || description.trim()) rows.push({ id: id || null, rank, date, description, row: i });
  }
  const page = recordPage(form);
  try {
    await (await client()).archiveEditor.setRanks({
      personId: uuid(form, 'personId'),
      ranks: rows.map(({ id, rank, date, description }) => ({ id, rank, date: date || null, description: description || null })),
    });
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') redirect(`/sign-in?next=${encodeURIComponent(page)}`);
    if (rpcErrorCode(error) === 'SECOND_FACTOR_REQUIRED') redirect(`/account/security?next=${encodeURIComponent(page)}`);
    const state = formStateFromFailure(error, values);
    // The service names the rows it was sent; the form names the rows on the page.
    if (state.fields) {
      state.fields = Object.fromEntries(
        Object.entries(state.fields).map(([key, message]) => {
          const match = /^ranks\.(\d+)\.(rank|date|description)$/.exec(key);
          const row = match ? rows[Number(match[1])]?.row : undefined;
          return [row === undefined ? key : `ranks.${row}.${match![2]}`, message];
        }),
      );
    }
    await keepFormResult({ form: RECORD_RANKS_FORM, page, anchor: outcomeTarget(RECORD_RANKS_FORM, state, true) }, state);
    return;
  }
  redirect(doneAt(page, 'ranks-saved'));
}

/** "Save" / "Clear the mark" of "Teacher not known" (archiveEditor.setTeacherUnknown, ADR 0098). */
export async function saveRecordTeacherUnknownAction(_previous: FormState, form: FormData): Promise<void> {
  const unknown = textValue(form, 'intent', 10) !== 'clear';
  const values = { lineageId: textValue(form, 'lineageId', 40), source: textValue(form, 'source', 4000), publicSource: textValue(form, 'publicSource', 600) };
  await run(form, RECORD_TEACHER_UNKNOWN_FORM, values, async (c) => {
    const result = await c.archiveEditor.setTeacherUnknown({
      personId: uuid(form, 'personId'),
      unknown,
      lineageId: unknown ? values.lineageId || null : null,
      source: unknown ? values.source || null : null,
      publicSource: unknown ? values.publicSource || null : null,
    });
    return !result.changed ? 'unchanged' : unknown ? 'teacher-unknown' : 'teacher-unknown-cleared';
  });
}

// --- Books and articles (ADR 0100) ----------------------------------------------------------------

/** "Add the work" (bibliography.add): a new work of the catalogue, tied to this record. */
export async function addRecordWorkAction(_previous: FormState, form: FormData): Promise<void> {
  const posted = postedWork(form);
  await run(form, addFormId(RECORD_WORKS_PREFIX), posted.values, async (c) => {
    const added = await c.bibliography.add({ personId: uuid(form, 'personId'), role: posted.role, work: workInput(posted.work), allowDuplicate: posted.allowDuplicate });
    // ADR 0101: the cover after the work. The work stays when its picture is refused: the page says
    // so, and "Change" under the work takes another picture.
    const cover = postedCover(form);
    if (cover.file) {
      try {
        await c.bibliography.setCover({ entryId: added.id, file: cover.file });
      } catch (error) {
        unstable_rethrow(error);
        return 'work-added-no-cover';
      }
    }
    return 'work-added';
  });
}

/** "Save" of one work (bibliography.update when its details are on the form, then bibliography.tie for the role). */
export async function saveRecordWorkAction(_previous: FormState, form: FormData): Promise<void> {
  const posted = postedWork(form);
  const entryId = uuid(form, 'entryId');
  await run(form, editFormId(RECORD_WORKS_PREFIX, entryId), posted.values, async (c) => {
    if (form.get('details') === '1') await c.bibliography.update({ entryId, work: workInput(posted.work) });
    if (form.get('details') === '1') {
      const cover = postedCover(form);
      if (cover.remove) await c.bibliography.removeCover({ entryId });
      else if (cover.file) await c.bibliography.setCover({ entryId, file: cover.file });
    }
    await c.bibliography.tie({ personId: uuid(form, 'personId'), entryId, role: posted.role });
    return 'work-saved';
  });
}

/** "Add to this profile" (bibliography.tie): a work found in the catalogue. */
export async function tieRecordWorkAction(_previous: FormState, form: FormData): Promise<void> {
  const role = textValue(form, 'role', 20);
  const entryId = uuid(form, 'entryId');
  await run(form, tieFormId(RECORD_WORKS_PREFIX, entryId), { role }, async (c) => {
    await c.bibliography.tie({ personId: uuid(form, 'personId'), entryId, role });
    return 'work-tied';
  }, true);
}

/** "Remove from this profile" (bibliography.untie): the work stays in the catalogue. */
export async function untieRecordWorkAction(_previous: FormState, form: FormData): Promise<void> {
  const entryId = uuid(form, 'entryId');
  await run(form, untieFormId(RECORD_WORKS_PREFIX, entryId), {}, async (c) => {
    await c.bibliography.untie({ personId: uuid(form, 'personId'), entryId });
    return 'work-untied';
  });
}

/** "Link as the author" (bibliography.tie, ADR 0104): a record one of the work's authors matches. */
export async function linkRecordWorkAuthorAction(_previous: FormState, form: FormData): Promise<void> {
  const entryId = uuid(form, 'entryId');
  const personId = uuid(form, 'personId');
  await run(form, authorFormId(RECORD_WORKS_PREFIX, entryId, personId), {}, async (c) => {
    await c.bibliography.tie({ personId, entryId, role: 'author' });
    return 'author-linked';
  });
}
