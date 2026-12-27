// /admin/archive/works/new (tester feedback 2026-12-27, docs/adr/0104-library-authors-photo-details.md):
// a book or an article entered in the Library itself, not from a person's record. After it is saved, its
// own page (../[id]/page.tsx) suggests the profiles its authors' names match. For an archivist or an
// administrator whose session passed the second factor. No JavaScript of its own.

import type { Metadata } from 'next';
import Link from 'next/link';

import { PageRedirect } from '@/components/account/page-redirect';
import { getAdminT } from '@/components/admin/i18n/server';
import { CoverField, DetailFields, Message } from '@/components/bibliography/bibliography-editor';
import { addFormId } from '@/components/bibliography/form-ids';
import { buttonVariants } from '@/components/ui/button-variants';
import { IDLE } from '@/lib/form-state';
import { guardRoute } from '@/server/auth/web';
import { readFormResult } from '@/server/forms/flash';
import { LIBRARY_WORK_PREFIX } from '../../form-ids';
import { Column } from '../../grid-parts';
import { ArchiveDenied } from '../../record-search';
import { addLibraryWorkAction } from '../actions';

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getAdminT();
  return { title: t('Add a book or article'), robots: { index: false } };
}

export default async function NewLibraryWorkPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const guard = await guardRoute('/admin/archive', '/admin/archive/works/new');
  if (guard.redirectTo) return <PageRedirect to={guard.redirectTo} />;
  const t = await getAdminT();
  if (guard.forbidden) return <ArchiveDenied t={t} />;
  const form = addFormId(LIBRARY_WORK_PREFIX);
  const state = (await readFormResult(form, query.outcome)) ?? IDLE;
  return (
    <Column>
      <div className="max-w-[46rem]">
        <p className="eyebrow">
          <Link href="/admin/archive/works" className="link inline-flex min-h-11 items-center">
            {t('Library')}
          </Link>
        </p>
        <h1 className="mt-2 font-display text-feature">{t('Add a book or article')}</h1>
        <p className="mt-3 max-w-[60ch] text-ui text-fg-muted">{t('It shows in the public Library at once. After it is saved, you link the people it concerns; a profile with the name of an author is suggested to you.')}</p>
        <form id={form} action={addLibraryWorkAction.bind(null, IDLE)} encType="multipart/form-data" noValidate className="mt-8 grid gap-4" data-testid="library-work-add-form">
          <Message t={t} form={form} state={state} />
          <DetailFields t={t} locale={t.locale} form={form} state={state} work={null} />
          <CoverField t={t} form={form} state={state} hasCover={false} />
          {state.status === 'error' && state.fields?.['work.title']?.startsWith('A work with this title') ? (
            <label className="flex min-h-11 cursor-pointer items-center gap-3 text-ui">
              <input type="checkbox" name="allowDuplicate" value="on" className="size-6" />
              {t('It is a different work (another edition, say): enter it again')}
            </label>
          ) : null}
          <div>
            <button type="submit" className={buttonVariants({ variant: 'primary', size: 'lg' })} data-testid="library-work-add">
              {t('Add the work')}
            </button>
          </div>
        </form>
      </div>
    </Column>
  );
}
