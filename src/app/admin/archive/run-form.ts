// What the Server Actions of the archive's small pages share (ADR 0104: ./works, ./photos): the ids a
// form posts, the client for this request's session, and one call whose refusal goes back to its form
// (keepFormResult) and whose success goes to the page's outcome note.

import { randomBytes } from 'node:crypto';

import { headers } from 'next/headers';
import { redirect, unstable_rethrow } from 'next/navigation';

import { atOutcome } from '@/components/relationships/outcome-id';
import { textValue } from '@/lib/form-data';
import { outcomeTarget } from '@/lib/form-state';
import { getRequestPrincipal } from '@/server/auth/web';
import { keepFormResult } from '@/server/forms/flash';
import { formStateFromFailure, rpcErrorCode } from '@/server/rpc/form';
import { serverClient } from '@/server/rpc/server';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function postedUuid(form: FormData, name: string): string {
  const value = textValue(form, name, 40);
  return UUID.test(value) ? value : '';
}

type Client = ReturnType<typeof serverClient>;

/** `call` answers the page to open and what was done there. */
export async function runForm(
  { form, page, values = {} }: { form: string; page: string; values?: Record<string, string> },
  call: (client: Client) => Promise<{ page: string; done: string }>,
): Promise<never> {
  let result: { page: string; done: string };
  try {
    result = await call(serverClient(await headers(), await getRequestPrincipal()));
  } catch (error) {
    unstable_rethrow(error);
    const here = page.split('?')[0]!;
    if (rpcErrorCode(error) === 'UNAUTHORIZED') redirect(`/sign-in?next=${encodeURIComponent(here)}`);
    if (rpcErrorCode(error) === 'SECOND_FACTOR_REQUIRED') redirect(`/account/security?next=${encodeURIComponent(here)}`);
    const state = formStateFromFailure(error, values);
    return keepFormResult({ form, page, anchor: outcomeTarget(form, state, true) }, state);
  }
  redirect(atOutcome(`${result.page}?done=${result.done}&n=${randomBytes(6).toString('base64url')}`));
}
