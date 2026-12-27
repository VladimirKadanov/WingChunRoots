// /admin/archive/photos/<id> (tester feedback 2026-12-27, docs/adr/0104-library-authors-photo-details.md): one
// photo of a record the archive keeps: its caption, the year and the place it was taken, and the
// people in it, each found by name and linked to their profile. Naming a living person needs no
// consent (owner decision 2026-12-27); a person who is not public is marked here and never shown on the
// public page. For an archivist or an administrator whose session passed the second factor. Native
// forms, no JavaScript of its own.

import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Link from 'next/link';

import { LoadError } from '@/components/account/load-error';
import { PageRedirect } from '@/components/account/page-redirect';
import { NameText } from '@/components/account/person-names';
import { loadErrorWords } from '@/components/admin/i18n/load-error-words';
import { getAdminT } from '@/components/admin/i18n/server';
import { Field, fieldClass, Message } from '@/components/bibliography/bibliography-editor';
import { KeepTyped } from '@/components/forms/keep-typed';
import { OutcomeNote } from '@/components/relationships/parts';
import { buttonVariants } from '@/components/ui/button-variants';
import { cx } from '@/lib/cx';
import { type FormState, IDLE } from '@/lib/form-state';
import { guardRoute } from '@/server/auth/web';
import { readFormResult } from '@/server/forms/flash';
import { pageRead, rpcErrorCode } from '@/server/rpc/form';
import { serverClient } from '@/server/rpc/server';
import { PHOTO_CAPTION_MAX, PHOTO_PEOPLE_MAX, PHOTO_PLACE_MAX } from '@/server/services/archive-photo-details';
import { PHOTO_DETAILS_FORM, photoPersonFormId } from '../../form-ids';
import { Column } from '../../grid-parts';
import { archiveLoadError } from '../../labels';
import { RecordLine } from '../../parts';
import { ArchiveDenied, RecordSearch } from '../../record-search';
import { namePhotoPersonAction, savePhotoDetailsAction, unnamePhotoPersonAction } from '../actions';

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getAdminT();
  return { title: t('Photo of a record'), robots: { index: false } };
}

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const UUID = /^[0-9a-f-]{36}$/i;

export default async function ArchivePhotoPage({ params, searchParams }: Props) {
  const { id } = await params;
  const query = await searchParams;
  const page = UUID.test(id) ? `/admin/archive/photos/${id}` : '/admin/archive/people';
  const guard = await guardRoute('/admin/archive', page);
  if (guard.redirectTo) return <PageRedirect to={guard.redirectTo} />;
  const t = await getAdminT();
  if (guard.forbidden) return <ArchiveDenied t={t} />;
  const client = serverClient(await headers(), guard.principal);
  const photo = await pageRead(
    client.archiveEditor.photo({ photoId: id }).catch((error: unknown) => {
      if (rpcErrorCode(error) === 'NOT_FOUND' || rpcErrorCode(error) === 'BAD_REQUEST') return 'missing' as const;
      throw error;
    }),
  );
  if (!photo) return <LoadError words={loadErrorWords(t)} {...archiveLoadError(t)} retryHref={page} />;
  if (photo === 'missing') {
    return (
      <Column>
        <h1 className="font-display text-feature">{t('No such photo')}</h1>
        <p className="mt-3 text-ui">
          <Link href="/admin/archive/people" className="link inline-flex min-h-11 items-center">
            {t('Archive: people and records')}
          </Link>
        </p>
      </Column>
    );
  }
  const q = typeof query.q === 'string' ? query.q.slice(0, 200) : '';
  const search = photo.editable && q.trim() ? await pageRead(client.archiveEditor.search({ q })) : undefined;
  // A failed search is not "nobody has this name": that would invite a duplicate record.
  if (search === null) return <LoadError words={loadErrorWords(t)} {...archiveLoadError(t)} retryHref={`${page}?q=${encodeURIComponent(q)}`} />;
  const found = search?.records ?? null;
  const states = new Map<string, FormState>();
  for (const form of [PHOTO_DETAILS_FORM, ...photo.people.map((p) => photoPersonFormId('remove', p.id)), ...(found ?? []).map((r) => photoPersonFormId('add', r.id))]) {
    const state = await readFormResult(form, query.outcome);
    if (state) states.set(form, state);
  }
  const state = states.get(PHOTO_DETAILS_FORM) ?? IDLE;
  const named = new Set(photo.people.map((p) => p.id));
  const done =
    query.done === 'saved'
      ? t('The photo’s details are saved.')
      : query.done === 'named'
        ? t('The person is named in the photo.')
        : query.done === 'unnamed'
          ? t('The person is off the photo.')
          : null;
  return (
    <Column>
      <div className="max-w-[46rem]">
        <p className="eyebrow">
          <Link href={`/admin/review/records/${photo.record.slug}`} className="link inline-flex min-h-11 items-center" data-testid="photo-record-link">
            <NameText name={photo.record.name} />
          </Link>
        </p>
        <h1 className="mt-2 font-display text-feature">{t('Photo of a record')}</h1>
        {done ? (
          <div key={`${String(query.done)}-${String(query.n)}`} className="mt-5">
            <OutcomeNote testId="photo-outcome">{done}</OutcomeNote>
          </div>
        ) : null}
        <KeepTyped stamp={`${String(query.n)}-${String(query.outcome)}`} note={t('What you typed in the other parts of this page is still there. It is not saved yet.')} />
        <div className="mt-6 grid gap-8">
          {/* eslint-disable-next-line @next/next/no-img-element -- the photo routes serve WebP renditions; next/image is off (next.config.ts). */}
          <img src={photo.full} alt={photo.caption ?? ''} width={photo.width} height={photo.height} className="h-auto max-h-[60svh] w-auto max-w-full rounded-sm bg-surface-2 object-contain" />
          {photo.refusal ? <p className="rounded-sm bg-surface-2 px-4 py-4 text-ui">{t(photo.refusal)}</p> : null}
          {photo.editable ? (
            <form id={PHOTO_DETAILS_FORM} action={savePhotoDetailsAction.bind(null, IDLE)} noValidate className="grid gap-4" data-testid="photo-details-form">
              <Message t={t} form={PHOTO_DETAILS_FORM} state={state} />
              <input type="hidden" name="photoId" value={photo.id} />
              <Field t={t} form={PHOTO_DETAILS_FORM} name="caption" label={t('Caption')} hint={t('What the photo shows. Read aloud in place of the photo.')} state={state} optional>
                {(props) => <input {...props} name="caption" type="text" maxLength={PHOTO_CAPTION_MAX} autoComplete="off" defaultValue={state.values?.caption ?? photo.caption ?? ''} className={fieldClass} />}
              </Field>
              <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,3fr)]">
                <Field t={t} form={PHOTO_DETAILS_FORM} name="takenYear" label={t('Year')} state={state} optional>
                  {(props) => <input {...props} name="takenYear" type="text" inputMode="numeric" maxLength={4} autoComplete="off" defaultValue={state.values?.takenYear ?? photo.takenYear ?? ''} className={fieldClass} />}
                </Field>
                <Field t={t} form={PHOTO_DETAILS_FORM} name="takenPlace" label={t('Place')} hint={t('A city, a school or an event, as it should be shown.')} state={state} optional>
                  {(props) => <input {...props} name="takenPlace" type="text" maxLength={PHOTO_PLACE_MAX} autoComplete="off" defaultValue={state.values?.takenPlace ?? photo.takenPlace ?? ''} className={fieldClass} />}
                </Field>
              </div>
              <div>
                <button type="submit" className={buttonVariants({ variant: 'primary', size: 'lg' })} data-testid="photo-details-save">
                  {t('Save')}
                </button>
              </div>
            </form>
          ) : null}
          <section aria-labelledby="photo-people-heading" className="grid gap-3">
            <h2 id="photo-people-heading" className="font-display text-2xl">
              {t('People in the photo')}
            </h2>
            <p className="max-w-[60ch] text-sm text-fg-muted">{t('Shown under the photo in this order, each with a link to their profile. A person who is not public is not shown.')}</p>
            {photo.people.length > 0 ? (
              <ul className="grid" data-testid="photo-people">
                {photo.people.map((person) => {
                  const form = photoPersonFormId('remove', person.id);
                  return (
                    <RecordLine key={person.id} t={t} record={person}>
                      {photo.editable ? (
                        <form id={form} action={unnamePhotoPersonAction.bind(null, IDLE)} noValidate className="grid gap-2">
                          <Message t={t} form={form} state={states.get(form) ?? IDLE} />
                          <input type="hidden" name="photoId" value={photo.id} />
                          <input type="hidden" name="personId" value={person.id} />
                          <button type="submit" className={cx(buttonVariants({ variant: 'secondary', size: 'sm' }), 'min-h-11')} data-testid="photo-person-remove">
                            {t('Remove from the photo')}
                          </button>
                        </form>
                      ) : null}
                    </RecordLine>
                  );
                })}
              </ul>
            ) : (
              <p className="text-ui">{t('Nobody is named yet.')}</p>
            )}
            {photo.editable && photo.people.length < PHOTO_PEOPLE_MAX ? (
              <RecordSearch t={t} page={page} query={q} records={found}>
                {(record) => {
                  const form = photoPersonFormId('add', record.id);
                  if (named.has(record.id)) return <span className="inline-flex min-h-11 items-center text-ui">{t('Already named in the photo.')}</span>;
                  return (
                    <form id={form} action={namePhotoPersonAction.bind(null, IDLE)} noValidate className="grid gap-2">
                      <Message t={t} form={form} state={states.get(form) ?? IDLE} />
                      <input type="hidden" name="photoId" value={photo.id} />
                      <input type="hidden" name="personId" value={record.id} />
                      <input type="hidden" name="q" value={q} />
                      <button type="submit" className={cx(buttonVariants({ variant: 'secondary', size: 'sm' }), 'min-h-11')} data-testid="photo-person-add">
                        {t('Name in the photo')}
                      </button>
                    </form>
                  );
                }}
              </RecordSearch>
            ) : null}
          </section>
        </div>
      </div>
    </Column>
  );
}
