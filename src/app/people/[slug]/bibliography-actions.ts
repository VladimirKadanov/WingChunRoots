'use server';

// Staff's "Remove a book or article" on a person's profile (owner decision 2026-12-21,
// docs/adr/0100-bibliography.md): one work of the catalogue, off every public page, with a reason
// kept in the audit log and sent to the account that entered it. A thin Server Action over
// bibliography.remove; the service checks the role and the second factor again. ADR 0101: or only
// the work's cover picture (bibliography.removeCover), with the same reason and notice.

import { headers } from 'next/headers';
import { redirect, unstable_rethrow } from 'next/navigation';

import { textValue } from '@/lib/form-data';
import { type FormState, outcomeTarget } from '@/lib/form-state';
import { getRequestPrincipal } from '@/server/auth/web';
import { keepFormResult } from '@/server/forms/flash';
import { formStateFromFailure, rpcErrorCode } from '@/server/rpc/form';
import { serverClient } from '@/server/rpc/server';
import { PROFILE_WORK_REMOVE_FORM } from './form-ids';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** "Remove the work" (bibliography.remove): then the profile, without it; a refusal is kept for the page. */
export async function removeProfileWorkAction(_previous: FormState, form: FormData): Promise<never> {
  const slug = textValue(form, 'slug', 200);
  const id = textValue(form, 'id', 40);
  const reason = textValue(form, 'reason', 2000);
  const page = SLUG.test(slug) ? `/people/${slug}` : '/';
  // ADR 0101: "Remove only the cover" sends `what=cover`: the work stays, without its picture.
  const coverOnly = form.get('what') === 'cover';
  try {
    const client = serverClient(await headers(), await getRequestPrincipal());
    const entryId = UUID.test(id) ? id : '';
    if (coverOnly) await client.bibliography.removeCover({ entryId, reason });
    else await client.bibliography.remove({ entryId, reason });
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') redirect(`/sign-in?next=${encodeURIComponent(page)}`);
    const state = formStateFromFailure(error, { reason, id });
    return keepFormResult({ form: PROFILE_WORK_REMOVE_FORM, page, anchor: outcomeTarget(PROFILE_WORK_REMOVE_FORM, state, false) }, state);
  }
  redirect(`${page}?work-removed=${coverOnly ? 'cover' : '1'}#works-heading`);
}
