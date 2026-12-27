'use server';

// The Server Actions of a work's page in the control panel (ADR 0104): thin wrappers over
// bibliography.add, .update, .setCover, .removeCover, .tie, .untie and .remove (src/server/rpc/parity.ts).

import { unstable_rethrow } from 'next/navigation';

import { addFormId, authorFormId, editFormId, tieFormId, untieFormId } from '@/components/bibliography/form-ids';
import { postedCover, postedWork, workInput } from '@/lib/bibliography-form';
import { textValue } from '@/lib/form-data';
import type { FormState } from '@/lib/form-state';
import { LIBRARY_WORK_PREFIX, LIBRARY_WORK_REMOVE_FORM } from '../form-ids';
import { postedUuid, runForm } from '../run-form';

const NEW = '/admin/archive/works/new';
const workPage = (id: string) => (id ? `/admin/archive/works/${id}` : NEW);

/** "Add the work" (bibliography.add without a profile): entered in the Library itself. */
export async function addLibraryWorkAction(_previous: FormState, form: FormData): Promise<void> {
  const posted = postedWork(form);
  await runForm({ form: addFormId(LIBRARY_WORK_PREFIX), page: NEW, values: posted.values }, async (c) => {
    const added = await c.bibliography.add({ work: workInput(posted.work), allowDuplicate: posted.allowDuplicate });
    // ADR 0101: the work stays when its picture is refused; the page says so.
    const { file } = postedCover(form);
    if (file) {
      try {
        await c.bibliography.setCover({ entryId: added.id, file });
      } catch (error) {
        unstable_rethrow(error);
        return { page: workPage(added.id), done: 'added-no-cover' };
      }
    }
    return { page: workPage(added.id), done: 'added' };
  });
}

/** "Save" (bibliography.update, then the cover). */
export async function saveLibraryWorkAction(_previous: FormState, form: FormData): Promise<void> {
  const posted = postedWork(form);
  const entryId = postedUuid(form, 'entryId');
  const libraryListed = form.get('libraryListed') === '1';
  await runForm({ form: editFormId(LIBRARY_WORK_PREFIX, entryId), page: workPage(entryId), values: { ...posted.values, libraryListed: libraryListed ? '1' : '' } }, async (c) => {
    await c.bibliography.update({ entryId, work: workInput(posted.work), libraryListed });
    const cover = postedCover(form);
    if (cover.remove) await c.bibliography.removeCover({ entryId });
    else if (cover.file) await c.bibliography.setCover({ entryId, file: cover.file });
    return { page: workPage(entryId), done: 'saved' };
  });
}

/** "Link as the author" and "Link to the work" (bibliography.tie). */
export async function tieLibraryWorkAction(_previous: FormState, form: FormData): Promise<void> {
  const entryId = postedUuid(form, 'entryId');
  const personId = postedUuid(form, 'personId');
  const role = textValue(form, 'role', 20);
  const query = textValue(form, 'q', 200);
  // A suggested author's form posts no role.
  const id = role ? tieFormId(LIBRARY_WORK_PREFIX, personId) : authorFormId(LIBRARY_WORK_PREFIX, entryId, personId);
  await runForm({ form: id, page: query ? `${workPage(entryId)}?q=${encodeURIComponent(query)}` : workPage(entryId), values: { role } }, async (c) => {
    await c.bibliography.tie({ personId, entryId, role: role || 'author' });
    return { page: workPage(entryId), done: 'linked' };
  });
}

/** "Remove the work" (bibliography.remove): off every public page, with the reason. */
export async function removeLibraryWorkAction(_previous: FormState, form: FormData): Promise<void> {
  const entryId = postedUuid(form, 'entryId');
  const reason = textValue(form, 'reason', 4000);
  await runForm({ form: LIBRARY_WORK_REMOVE_FORM, page: workPage(entryId), values: { reason } }, async (c) => {
    await c.bibliography.remove({ entryId, reason });
    return { page: workPage(entryId), done: 'removed' };
  });
}

/** "Remove from this work" (bibliography.untie). */
export async function untieLibraryWorkAction(_previous: FormState, form: FormData): Promise<void> {
  const entryId = postedUuid(form, 'entryId');
  const personId = postedUuid(form, 'personId');
  await runForm({ form: untieFormId(LIBRARY_WORK_PREFIX, personId), page: workPage(entryId) }, async (c) => {
    await c.bibliography.untie({ personId, entryId });
    return { page: workPage(entryId), done: 'unlinked' };
  });
}
