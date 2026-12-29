// /admin/archive/works (walkthrough 2026-12-27, docs/adr/0105-walkthrough-2026-12-27.md): the Library in
// the control panel, so that its works have a place in the navigation: every work of the public
// Library, the newest first (bibliography.library), or the first works that match the words, also
// those outside the public Library (bibliography.search, which shows the archive's staff the whole
// catalogue). Each opens its own page (./[id]/page.tsx). For an archivist or an administrator whose
// session passed the second factor. A GET form, no JavaScript of its own.

import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Link from 'next/link';

import { LoadError } from '@/components/account/load-error';
import { PageRedirect } from '@/components/account/page-redirect';
import { loadErrorWords } from '@/components/admin/i18n/load-error-words';
import { getAdminT } from '@/components/admin/i18n/server';
import { Citation } from '@/components/bibliography/citation';
import { buttonVariants } from '@/components/ui/button-variants';
import { guardRoute } from '@/server/auth/web';
import { pageRead } from '@/server/rpc/form';
import { serverClient } from '@/server/rpc/server';
import type { BibliographyCover, BibliographyDetails } from '@/server/services/bibliography';
import { Column, fieldClass, Pager } from '../grid-parts';
import { archiveLoadError } from '../labels';
import { ArchiveDenied } from '../record-search';

export const instant = false;

const PAGE = '/admin/archive/works';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getAdminT();
  return { title: t('Library'), robots: { index: false } };
}

export default async function LibraryWorksPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const guard = await guardRoute('/admin/archive', PAGE);
  if (guard.redirectTo) return <PageRedirect to={guard.redirectTo} />;
  const t = await getAdminT();
  if (guard.forbidden) return <ArchiveDenied t={t} />;
  const q = typeof query.q === 'string' ? query.q.trim().slice(0, 200) : '';
  const wanted = typeof query.page === 'string' ? Number.parseInt(query.page, 10) : 1;
  const client = serverClient(await headers(), guard.principal);
  const list = await pageRead<{ works: (BibliographyDetails & { id: string; cover: BibliographyCover | null })[]; total: number; page: number; pages: number }>(
    q
      ? client.bibliography.search({ q }).then(({ hits }) => ({ works: hits, total: hits.length, page: 1, pages: 1 }))
      : client.bibliography.library({ page: wanted >= 1 ? wanted : 1 }).then(({ works, total, page, pageSize }) => ({ works, total, page, pages: Math.max(1, Math.ceil(total / pageSize)) })),
  );
  if (!list) return <LoadError words={loadErrorWords(t)} {...archiveLoadError(t)} retryHref={PAGE} />;
  return (
    <Column>
      <div className="max-w-[46rem]">
        <p className="eyebrow">{t('Archive editor')}</p>
        <h1 className="mt-2 font-display text-feature">{t('Library')}</h1>
        <p className="mt-3 max-w-[60ch] text-ui text-fg-muted">{t('Every book and article of the public Library. Open one to change it, link people to it or remove it.')}</p>
        <p className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-ui">
          <Link href={`${PAGE}/new`} className={buttonVariants({ variant: 'secondary' })} data-testid="library-works-add">
            {t('Add a book or article')}
          </Link>
          <Link href="/library" className="link inline-flex min-h-11 items-center">
            {t('See the public Library')}
          </Link>
        </p>
        <form method="get" action={PAGE} role="search" className="mt-6 flex flex-wrap items-end gap-3" data-testid="library-works-search">
          <div className="grid min-w-0 grow basis-64 gap-1.5">
            <label htmlFor="library-works-q" className="text-sm font-semibold">
              {t('Title, author or ISBN')}
            </label>
            <input id="library-works-q" name="q" type="search" defaultValue={q} maxLength={200} autoComplete="off" className={fieldClass} />
          </div>
          <button type="submit" className={buttonVariants({ variant: 'secondary', size: 'lg' })}>
            {t('Search')}
          </button>
        </form>
        {list.works.length === 0 ? (
          <p className="mt-6 text-ui" data-testid="library-works-empty">
            {q ? t('No book or article matches.') : t('No book or article is listed yet.')}
          </p>
        ) : (
          <>
            <p className="mt-6 text-sm text-fg-muted">
              {q ? t('The first {n} works that match, also those outside the public Library.', { n: t.num(list.total) }) : t.n(list.total, '{n} work in the Library', '{n} works in the Library')}
            </p>
            <ul className="mt-2 grid" data-testid="library-works">
              {list.works.map((work) => (
                <li key={work.id} className="grid gap-1 border-b border-border-subtle py-4">
                  <Citation t={t} locale={t.locale} work={work} />
                  <p className="text-sm">
                    <Link href={`${PAGE}/${work.id}`} className="link inline-flex min-h-11 items-center" data-testid="library-works-open">
                      {t('Open the work')}
                      <span className="sr-only">: {work.title}</span>
                    </Link>
                  </p>
                </li>
              ))}
            </ul>
          </>
        )}
        {q ? (
          <p className="mt-4 text-ui">
            <Link href={PAGE} className="link inline-flex min-h-11 items-center">
              {t('Show all')}
            </Link>
          </p>
        ) : (
          <div className="mt-6">
            <Pager t={t} page={list.page} pages={list.pages} href={(page) => `${PAGE}?page=${page}`} label={t('Pages of the Library')} />
          </div>
        )}
      </div>
    </Column>
  );
}
