// /admin/archive/works/<id> (docs/adr/0104-library-authors-photo-details.md): one work of the Library for the
// staff who keep the archive: the profiles its authors' names match, to confirm; everyone it is tied
// to, and a search to link another record; its details and cover. For an archivist or an administrator
// whose session passed the second factor. Native forms, no JavaScript of its own.

import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Link from 'next/link';

import { LoadError } from '@/components/account/load-error';
import { PageRedirect } from '@/components/account/page-redirect';
import { loadErrorWords } from '@/components/admin/i18n/load-error-words';
import { getAdminT } from '@/components/admin/i18n/server';
import { AuthorMatches } from '@/components/bibliography/author-matches';
import { CoverField, DetailFields, Field, Message, RoleField, roleLabel } from '@/components/bibliography/bibliography-editor';
import { Citation } from '@/components/bibliography/citation';
import { authorFormId, editFormId, tieFormId, untieFormId } from '@/components/bibliography/form-ids';
import { confirmFirst } from '@/components/confirm/confirm-first';
import { KeepTyped } from '@/components/forms/keep-typed';
import { OutcomeNote } from '@/components/relationships/parts';
import { buttonVariants } from '@/components/ui/button-variants';
import { cx } from '@/lib/cx';
import { type FormState, IDLE } from '@/lib/form-state';
import { guardRoute } from '@/server/auth/web';
import { readFormResult } from '@/server/forms/flash';
import { pageRead, rpcErrorCode } from '@/server/rpc/form';
import { serverClient } from '@/server/rpc/server';
import { LIBRARY_WORK_PREFIX, LIBRARY_WORK_REMOVE_FORM } from '../../form-ids';
import { Column, fieldClass } from '../../grid-parts';
import { archiveLoadError } from '../../labels';
import { RecordLine } from '../../parts';
import { ArchiveDenied, RecordSearch } from '../../record-search';
import { removeLibraryWorkAction, saveLibraryWorkAction, tieLibraryWorkAction, untieLibraryWorkAction } from '../actions';

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getAdminT();
  return { title: t('Book or article'), robots: { index: false } };
}

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const UUID = /^[0-9a-f-]{36}$/i;

export default async function LibraryWorkPage({ params, searchParams }: Props) {
  const { id } = await params;
  const query = await searchParams;
  const page = UUID.test(id) ? `/admin/archive/works/${id}` : '/admin/archive/works/new';
  const guard = await guardRoute('/admin/archive', page);
  if (guard.redirectTo) return <PageRedirect to={guard.redirectTo} />;
  const t = await getAdminT();
  if (guard.forbidden) return <ArchiveDenied t={t} />;
  const client = serverClient(await headers(), guard.principal);
  const work = await pageRead(
    client.archiveEditor.work({ entryId: id }).catch((error: unknown) => {
      if (rpcErrorCode(error) === 'NOT_FOUND' || rpcErrorCode(error) === 'BAD_REQUEST') return 'missing' as const;
      throw error;
    }),
  );
  if (!work) return <LoadError words={loadErrorWords(t)} {...archiveLoadError(t)} retryHref={page} />;
  if (work === 'missing') {
    return (
      <Column>
        <h1 className="font-display text-feature">{t('No such work')}</h1>
        <p className="mt-3 text-ui">
          <Link href="/admin/archive/works" className="link inline-flex min-h-11 items-center">
            {t('Library')}
          </Link>
        </p>
      </Column>
    );
  }
  const q = typeof query.q === 'string' ? query.q.slice(0, 200) : '';
  const search = q.trim() ? await pageRead(client.archiveEditor.search({ q })) : undefined;
  // A failed search is not "nobody has this name": that would invite a duplicate record.
  if (search === null) return <LoadError words={loadErrorWords(t)} {...archiveLoadError(t)} retryHref={`${page}?q=${encodeURIComponent(q)}`} />;
  const found = search?.records ?? null;
  const editForm = editFormId(LIBRARY_WORK_PREFIX, work.id);
  const states = new Map<string, FormState>();
  for (const form of [
    editForm,
    LIBRARY_WORK_REMOVE_FORM,
    ...work.authorMatches.map((m) => authorFormId(LIBRARY_WORK_PREFIX, work.id, m.person.id)),
    ...work.people.map((p) => untieFormId(LIBRARY_WORK_PREFIX, p.person.id)),
    ...(found ?? []).map((r) => tieFormId(LIBRARY_WORK_PREFIX, r.id)),
  ]) {
    const state = await readFormResult(form, query.outcome);
    if (state) states.set(form, state);
  }
  const editState = states.get(editForm) ?? IDLE;
  const removeState = states.get(LIBRARY_WORK_REMOVE_FORM) ?? IDLE;
  const listed = editState.values ? editState.values.libraryListed === '1' : work.libraryListed;
  const done =
    query.done === 'added'
      ? t('The work is in the Library. Link the people it concerns below.')
      : query.done === 'added-no-cover'
        ? t('The work is in the Library, but its cover picture could not be used. Choose another picture below.')
        : query.done === 'saved'
          ? t('The work is saved.')
          : query.done === 'linked'
            ? t('The person is linked. The work shows on their profile too.')
            : query.done === 'unlinked'
              ? t('The person is off this work.')
              : query.done === 'removed'
                ? t('The work is off every public page. The reason is kept in the audit log.')
                : null;
  const onWork = new Map(work.people.map((p) => [p.person.id, p.role]));
  return (
    <Column>
      <div className="max-w-[46rem]">
        <p className="eyebrow">
          <Link href="/admin/archive/works" className="link inline-flex min-h-11 items-center">
            {t('Library')}
          </Link>
        </p>
        <h1 className="mt-2 font-display text-feature">{t('Book or article')}</h1>
        {done ? (
          <div key={`${String(query.done)}-${String(query.n)}`} className="mt-5">
            <OutcomeNote testId="library-work-outcome">{done}</OutcomeNote>
          </div>
        ) : null}
        <KeepTyped stamp={`${String(query.n)}-${String(query.outcome)}`} note={t('What you typed in the other parts of this page is still there. It is not saved yet.')} />
        <div className="mt-6 grid gap-8">
          <div className="grid gap-3">
            <Citation t={t} locale={t.locale} work={work} />
            {work.removed ? (
              <p className="text-sm">
                <span className="font-semibold">{t('Taken off the public pages by the moderators.')}</span> {t('Reason: {reason}', { reason: work.removed.reason })}
              </p>
            ) : (
              <AuthorMatches t={t} prefix={LIBRARY_WORK_PREFIX} entryId={work.id} matches={work.authorMatches} states={states} link={tieLibraryWorkAction} />
            )}
          </div>

          <section aria-labelledby="work-people-heading" className="grid gap-3">
            <h2 id="work-people-heading" className="font-display text-2xl">
              {t('People of this work')}
            </h2>
            {work.people.length > 0 ? (
              <ul className="grid" data-testid="library-work-people">
                {work.people.map(({ person, role, canChange }) => {
                  const form = untieFormId(LIBRARY_WORK_PREFIX, person.id);
                  return (
                    <RecordLine key={person.id} t={t} record={person}>
                      <span className="inline-flex min-h-11 items-center text-ui">{roleLabel(t, role)}</span>
                      {canChange ? (
                        <form id={form} action={untieLibraryWorkAction.bind(null, IDLE)} noValidate className="grid gap-2">
                          <Message t={t} form={form} state={states.get(form) ?? IDLE} />
                          <input type="hidden" name="entryId" value={work.id} />
                          <input type="hidden" name="personId" value={person.id} />
                          <button type="submit" className={cx(buttonVariants({ variant: 'secondary', size: 'sm' }), 'min-h-11')} data-testid="library-work-untie">
                            {t('Remove from this work')}
                          </button>
                        </form>
                      ) : null}
                    </RecordLine>
                  );
                })}
              </ul>
            ) : (
              <p className="text-ui">{t('Nobody is linked yet.')}</p>
            )}
            {work.removed ? null : (
              <>
                <h3 className="font-display text-lg">{t('Link another person')}</h3>
                <RecordSearch t={t} page={page} query={q} records={found}>
                  {(record) => {
                    const form = tieFormId(LIBRARY_WORK_PREFIX, record.id);
                    const state = states.get(form) ?? IDLE;
                    if (onWork.has(record.id)) return <span className="inline-flex min-h-11 items-center text-ui">{t('Already on this work.')}</span>;
                    if (record.stewardship === 'self') return <span className="inline-flex min-h-11 items-center text-sm text-fg-muted">{t('A member’s own profile: only they add works to it.')}</span>;
                    return (
                      <form id={form} action={tieLibraryWorkAction.bind(null, IDLE)} noValidate className="flex basis-full flex-wrap items-end gap-3">
                        <Message t={t} form={form} state={state} />
                        <input type="hidden" name="entryId" value={work.id} />
                        <input type="hidden" name="personId" value={record.id} />
                        <input type="hidden" name="q" value={q} />
                        <div className="min-w-0 grow basis-64">
                          <RoleField t={t} form={form} state={state} value="author" />
                        </div>
                        <button type="submit" className={buttonVariants({ variant: 'secondary', size: 'lg' })} data-testid="library-work-tie">
                          {t('Link to the work')}
                        </button>
                      </form>
                    );
                  }}
                </RecordSearch>
              </>
            )}
          </section>

          {work.removed ? null : (
            <section aria-labelledby="work-details-heading" className="grid gap-3">
              <h2 id="work-details-heading" className="font-display text-2xl">
                {t('Details')}
              </h2>
              <form id={editForm} action={saveLibraryWorkAction.bind(null, IDLE)} encType="multipart/form-data" noValidate className="grid gap-4" data-testid="library-work-form">
                <Message t={t} form={editForm} state={editState} />
                <input type="hidden" name="entryId" value={work.id} />
                {work.people.length > 0 ? <p className="text-sm text-fg-muted">{t('A change of the details shows on every profile the work is on.')}</p> : null}
                <DetailFields t={t} locale={t.locale} form={editForm} state={editState} work={work} />
                <CoverField t={t} form={editForm} state={editState} hasCover={work.cover !== null} />
                <label className="flex min-h-11 cursor-pointer items-center gap-3 text-ui">
                  <input type="checkbox" name="libraryListed" value="1" defaultChecked={listed} className="size-6 shrink-0" />
                  {t('Keep it in the Library even when no public profile is linked')}
                </label>
                <div>
                  <button type="submit" className={buttonVariants({ variant: 'primary', size: 'lg' })} data-testid="library-work-save">
                    {t('Save')}
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* Walkthrough 2026-12-27: a work nobody is linked to has no profile to be removed from. */}
          {work.removed ? null : (
            <details open={removeState.status === 'error'} className="border-t border-border-subtle pt-4">
              <summary className="link inline-flex min-h-11 cursor-pointer items-center text-ui" data-testid="library-work-remove-open">
                {t('Remove the work')}
              </summary>
              <form id={LIBRARY_WORK_REMOVE_FORM} action={removeLibraryWorkAction.bind(null, IDLE)} noValidate {...confirmFirst({ title: t('Remove this work?'), text: t('It leaves the Library and every profile, and cannot be put back here. The account that entered it reads your reason.'), yes: t('Remove the work'), no: t('Go back') })} className="mt-2 grid gap-4" data-testid="library-work-remove-form">
                <Message t={t} form={LIBRARY_WORK_REMOVE_FORM} state={removeState} />
                <input type="hidden" name="entryId" value={work.id} />
                <Field t={t} form={LIBRARY_WORK_REMOVE_FORM} name="reason" label={t('Reason for removing the work')} hint={t('Required. The work leaves the Library and every profile. The reason is kept in the audit log and sent to the account that entered it.')} state={removeState}>
                  {(props) => <textarea {...props} name="reason" rows={2} maxLength={1000} required defaultValue={removeState.values?.reason ?? ''} className={cx(fieldClass, 'py-2')} />}
                </Field>
                <div>
                  <button type="submit" className={buttonVariants({ variant: 'danger', size: 'lg' })} data-testid="library-work-remove">
                    {t('Remove the work')}
                  </button>
                </div>
              </form>
            </details>
          )}
        </div>
      </div>
    </Column>
  );
}
