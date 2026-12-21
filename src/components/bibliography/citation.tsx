// One work of the books and articles catalogue as it is cited (ADR 0100): the title in its own
// language (lang attribute), the English title when there is one, then what kind of work it is,
// the authors, where it appeared, the year and the language, the ISBN, a link and the note. Used by
// the public profile (English) and by the editors of the archive and of /dashboard/profile, which
// pass their own translating function. A Server Component: no JavaScript. ADR 0101: with a cover
// picture, the cover stands beside it.

import type { BibliographyCover, BibliographyDetails, BibliographyKind } from '@/server/services/bibliography';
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

/**
 * ADR 0101: the cover beside the citation, the whole picture on its transparent square (never
 * cropped). Decorative: the title next to it names the work, so it has no text of its own.
 */
function Cover({ cover }: { cover: BibliographyCover }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- the app's own WebP renditions, already sized; no image optimizer for them
    <img
      src={cover.small}
      srcSet={`${cover.small} 96w, ${cover.large} 512w`}
      sizes="80px"
      width={80}
      height={80}
      alt=""
      loading="lazy"
      decoding="async"
      className="size-20 shrink-0 object-contain"
      data-testid="work-cover"
    />
  );
}

export function Citation({ t, locale, work }: { t: Translate; locale: string; work: BibliographyDetails & { cover?: BibliographyCover | null } }) {
  if (work.cover) {
    return (
      <div className="flex items-start gap-3">
        <Cover cover={work.cover} />
        <div className="min-w-0 grow">
          <CitationText t={t} locale={locale} work={work} />
        </div>
      </div>
    );
  }
  return <CitationText t={t} locale={locale} work={work} />;
}

function CitationText({ t, locale, work }: { t: Translate; locale: string; work: BibliographyDetails }) {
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
