// One work of the books and articles catalogue as it is cited (ADR 0100): the title in its own
// language (lang attribute), the English title when there is one, then what kind of work it is,
// the authors, where it appeared, the year and the language, the ISBN, a link and the note. Used by
// the public profile (English) and by the editors of the archive and of /dashboard/profile, which
// pass their own translating function. A Server Component: no JavaScript.

import type { BibliographyDetails, BibliographyKind } from '@/server/services/bibliography';
import { languageName } from '@/lib/bibliography-langs';

export type Translate = (text: string, vars?: Readonly<Record<string, string | number>>) => string;

/** English as it stands (the public pages and /dashboard are English only, CLAUDE.md §2). */
export const english: Translate = (text, vars) => (vars ? text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole)) : text);

export function kindLabel(t: Translate, kind: BibliographyKind): string {
  switch (kind) {
    case 'book':
      return t('Book');
    case 'article':
      return t('Article');
    case 'chapter':
      return t('Chapter of a book');
    case 'thesis':
      return t('Thesis');
    default:
      return t('Other work');
  }
}

/** The host name shown beside a link, so a reader sees where it goes before opening it. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function Citation({ t, locale, work }: { t: Translate; locale: string; work: BibliographyDetails }) {
  const meta = [kindLabel(t, work.kind), work.authors, work.container, work.year === null ? null : String(work.year), work.lang ? languageName(work.lang, locale) : null].filter(
    (part): part is string => Boolean(part),
  );
  return (
    <div className="grid gap-1">
      <p className="font-semibold">
        <cite className="not-italic" lang={work.lang ?? undefined}>
          {work.title}
        </cite>
        {work.titleEn && work.titleEn !== work.title ? (
          <span className="font-normal text-fg-muted" lang="en">
            {' '}
            ({work.titleEn})
          </span>
        ) : null}
      </p>
      <p className="text-sm text-fg-muted">{meta.join(' · ')}</p>
      {work.isbn || work.url ? (
        <p className="flex flex-wrap items-center gap-x-4 text-sm">
          {work.isbn ? <span translate="no">ISBN {work.isbn}</span> : null}
          {work.url ? (
            <a href={work.url} rel="nofollow ugc noopener noreferrer" className="link inline-flex min-h-11 items-center gap-x-2">
              <span>{t('Open the link')}</span>
              <span className="text-fg-muted">{hostOf(work.url)}</span>
            </a>
          ) : null}
        </p>
      ) : null}
      {work.note ? <p className="max-w-[60ch] text-sm whitespace-pre-line">{work.note}</p> : null}
    </div>
  );
}
