// /library (owner decision 2026-12-21, docs/adr/0100-bibliography.md): the public library, every
// book and article of the shared catalogue that is tied to at least one public profile, the newest
// first, 30 a page. A plain GET form (words, kind, language) keeps the state in the address and is
// read on the server through bibliography.library (the same procedure as /api/v1), so the list is
// in the first HTML and works without JavaScript. Each work names the public people it is tied to
// and how (wrote it, about them, mentions them). A read that fails shows an error state with Retry,
// never an empty library (plan §5.6). ADR 0104: the staff who keep the archive also get "Add a book or
// article" and "Edit and link people" under each work; both open the control panel.

import type { Metadata } from 'next';
import Link from 'next/link';

import { Citation, english, kindLabel } from '@/components/bibliography/citation';
import { ChevronDownIcon } from '@/components/icons';
import { ErrorPanel } from '@/components/lineage/states';
import { LatinName } from '@/components/lineage/person-name';
import { buttonVariants } from '@/components/ui/button-variants';
import { languageName } from '@/lib/bibliography-langs';
import { cx } from '@/lib/cx';
import type { LibraryDto } from '@/server/dto/public';
import { getRequestPrincipal } from '@/server/auth/web';
import { BIBLIOGRAPHY_KINDS, isArchiveEditor } from '@/server/services/bibliography';
import { failure, lineageClient } from '../people/[slug]/data';

export const instant = false;

export const metadata: Metadata = {
  title: 'Library',
  description: 'Books and articles by Wing Chun teachers and about them, with links to the profiles of the people they concern.',
  alternates: { canonical: '/library' },
};

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
type Work = LibraryDto['works'][number];
type Filters = { q: string; kind: string; lang: string; page: number };

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? '';

function filtersOf(query: Record<string, string | string[] | undefined>): Filters {
  const page = Number.parseInt(one(query.page), 10);
  return { q: one(query.q).slice(0, 200), kind: one(query.kind).slice(0, 20), lang: one(query.lang).slice(0, 20), page: Number.isFinite(page) && page >= 1 ? page : 1 };
}

function hrefOf(f: Filters, page: number): string {
  const params = new URLSearchParams();
  if (f.q) params.set('q', f.q);
  if (f.kind) params.set('kind', f.kind);
  if (f.lang) params.set('lang', f.lang);
  if (page > 1) params.set('page', String(page));
  const text = params.toString();
  return text ? `/library?${text}` : '/library';
}

async function loadLibrary(f: Filters): Promise<LibraryDto | null> {
  const client = await lineageClient();
  try {
    return await client.bibliography.library({ q: f.q || undefined, kind: f.kind || undefined, lang: f.lang || undefined, page: f.page });
  } catch (error) {
    console.error(`[library] the library could not be loaded: ${failure(error)}`);
    return null;
  }
}

const fieldClass = 'block min-h-12 w-full min-w-0 rounded-sm border border-border-strong bg-surface-1 px-4 text-field text-fg hover:border-fg-muted focus-visible:border-fg';

function Select({ id, name, label, value, options }: { id: string; name: string; label: string; value: string; options: [string, string][] }) {
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-sm font-semibold">
        {label}
      </label>
      <div className="relative">
        <select id={id} name={name} defaultValue={value} className={cx(fieldClass, 'appearance-none pr-11')}>
          {options.map(([v, text]) => (
            <option key={v} value={v}>
              {text}
            </option>
          ))}
        </select>
        <ChevronDownIcon size={20} className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-fg-muted" />
      </div>
    </div>
  );
}

function SearchForm({ filters, langs }: { filters: Filters; langs: readonly string[] }) {
  const langOptions: [string, string][] = [['', 'All languages'], ...langs.map((l): [string, string] => [l, languageName(l, 'en')])];
  return (
    <form method="get" action="/library" role="search" aria-label="Search the library" className="mt-6 grid items-end gap-3 md:grid-cols-[minmax(0,1fr)_12rem_12rem_auto]" data-testid="library-search">
      <div className="grid gap-1.5">
        <label htmlFor="library-q" className="text-sm font-semibold">
          Title, author, publisher or year
        </label>
        <input id="library-q" name="q" type="search" defaultValue={filters.q} maxLength={200} autoComplete="off" className={fieldClass} />
      </div>
      <Select id="library-kind" name="kind" label="Kind" value={filters.kind} options={[['', 'All kinds'], ...BIBLIOGRAPHY_KINDS.map((k): [string, string] => [k, kindLabel(english, k)])]} />
      <Select id="library-lang" name="lang" label="Language" value={filters.lang} options={langOptions} />
      <button type="submit" className={cx(buttonVariants({ variant: 'primary' }), 'min-h-12')}>
        Search
      </button>
    </form>
  );
}

const ROLE: Record<Work['people'][number]['role'], string> = { author: 'Written by', about: 'About', mentioned: 'Mentions' };

function People({ work }: { work: Work }) {
  const groups = (['author', 'about', 'mentioned'] as const).map((role) => ({ role, people: work.people.filter((p) => p.role === role) })).filter((g) => g.people.length > 0);
  return (
    <>
      {groups.map((g) => (
        <p key={g.role} className="flex flex-wrap items-center gap-x-1.5 text-sm">
          <span className="text-fg-muted">{ROLE[g.role]}</span>
          {g.people.map((p, i) => (
            <span key={p.slug} className="inline-flex items-center">
              <Link href={`/people/${p.slug}`} prefetch={false} className="link inline-flex min-h-11 items-center">
                <LatinName name={p.displayName} />
              </Link>
              {i < g.people.length - 1 ? <span className="text-fg-muted">,</span> : null}
            </span>
          ))}
        </p>
      ))}
    </>
  );
}

export default async function LibraryPage({ searchParams }: Props) {
  const filters = filtersOf(await searchParams);
  const library = await loadLibrary(filters);
  const staff = isArchiveEditor(await getRequestPrincipal());
  const searched = Boolean(filters.q || filters.kind || filters.lang);
  const pages = library ? Math.max(1, Math.ceil(library.total / library.pageSize)) : 1;
  return (
    <div className="mx-auto max-w-content px-page pt-6 pb-10 md:pt-11 md:pb-14">
      <h1 className="font-display text-feature">Library</h1>
      <p className="mt-3 max-w-[60ch] text-ui text-fg-muted">
        Books and articles by Wing Chun teachers and about them. <span className="max-md:hidden">Each one links to the profiles of the people it concerns, when they have one here.</span>
      </p>
      {staff ? (
        <p className="mt-4">
          <Link href="/admin/archive/works/new" prefetch={false} className={buttonVariants({ variant: 'secondary' })} data-testid="library-add">
            Add a book or article
          </Link>
        </p>
      ) : null}
      <SearchForm filters={filters} langs={library?.langs ?? []} />
      {library === null ? (
        <ErrorPanel title="The library could not be loaded." className="mt-6">
          <p className="text-sm text-fg-muted">Nothing was changed. Try again in a moment.</p>
          <Link href={hrefOf(filters, filters.page)} className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
            Try again
          </Link>
        </ErrorPanel>
      ) : library.works.length === 0 ? (
        <div className="mt-8 grid gap-1" data-testid="library-empty">
          <p className="text-fg-muted">{searched ? 'No book or article matches.' : 'No book or article is listed yet.'}</p>
          {searched ? (
            <p className="text-sm">
              <Link href="/library" className="link inline-flex min-h-11 items-center">
                Show the whole library
              </Link>
            </p>
          ) : null}
          <p className="text-sm text-fg-muted">
            Wrote one, or one is about you?{' '}
            <Link href="/dashboard/profile#profile-works-heading" className="link inline-flex min-h-11 items-center">
              Add it to your profile
            </Link>
          </p>
        </div>
      ) : (
        <>
          <p className="mt-8 text-sm text-fg-muted" role="status" data-testid="library-count">
            {library.total.toLocaleString('en')} {library.total === 1 ? 'work' : 'works'}
            {pages > 1 ? ` · page ${library.page} of ${pages}` : ''}
          </p>
          <ul className="mt-3 grid gap-4" data-testid="library-list">
            {library.works.map((work) => (
              <li key={work.id} className="grid gap-1 border-b border-border-subtle pb-4" data-testid="library-work">
                <Citation t={english} locale="en" work={work} />
                <People work={work} />
                {staff ? (
                  <p className="text-sm">
                    <Link href={`/admin/archive/works/${work.id}`} prefetch={false} className="link inline-flex min-h-11 items-center" data-testid="library-edit">
                      Edit and link people
                      <span className="sr-only">: {work.title}</span>
                    </Link>
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
          {pages > 1 ? (
            <nav aria-label="Pages of the library" className="mt-6 flex flex-wrap gap-3">
              {library.page > 1 ? (
                <Link href={hrefOf(filters, library.page - 1)} className={buttonVariants({ variant: 'secondary' })} rel="prev">
                  Previous page
                </Link>
              ) : null}
              {library.page < pages ? (
                <Link href={hrefOf(filters, library.page + 1)} className={buttonVariants({ variant: 'secondary' })} rel="next">
                  Next page
                </Link>
              ) : null}
            </nav>
          ) : null}
        </>
      )}
    </div>
  );
}
