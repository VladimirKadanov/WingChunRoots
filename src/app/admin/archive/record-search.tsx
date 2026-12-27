// What the pages of one work and of one photo share (ADR 0104): the page when the session may not
// open it, and the search of a record by name (a GET form, no JavaScript) with its results.

import Link from 'next/link';
import type { ReactNode } from 'react';

import type { AdminT } from '@/components/admin/i18n/translate';
import { buttonVariants } from '@/components/ui/button-variants';
import type { ArchiveRecordRef } from '@/server/services/archive-editor';
import { Column, fieldClass } from './grid-parts';
import { RecordLine } from './parts';

export function ArchiveDenied({ t }: { t: AdminT }) {
  return (
    <Column>
      <div className="max-w-[46rem]">
        <p className="eyebrow">{t('Archive editor')}</p>
        <h1 className="mt-2 font-display text-feature">{t('Not available')}</h1>
        <p className="mt-3 max-w-[56ch] text-fg-muted" data-testid="archive-denied">
          {t("You don't have access to the archive editor. It is available to archivists and administrators.")}
        </p>
        <p className="mt-8 border-t border-border-subtle pt-5 text-ui">
          <Link href="/admin" className="link inline-flex min-h-11 items-center">
            {t('Back to administration')}
          </Link>
        </p>
      </div>
    </Column>
  );
}

/** The search and, under each record it found, what `children` offers for it. */
export function RecordSearch({ t, page, query, records, children }: { t: AdminT; page: string; query: string; records: readonly ArchiveRecordRef[] | null; children: (record: ArchiveRecordRef) => ReactNode }) {
  return (
    <div className="grid gap-3" id="record-search">
      <form method="get" action={`${page}#record-search`} role="search" className="flex flex-wrap items-end gap-3" data-testid="record-search-form">
        <div className="grid min-w-0 grow basis-64 gap-1.5">
          <label htmlFor="record-search-q" className="text-sm font-semibold">
            {t('Name or address of a record')}
          </label>
          <input id="record-search-q" name="q" type="search" defaultValue={query} maxLength={200} autoComplete="off" className={fieldClass} />
        </div>
        <button type="submit" className={buttonVariants({ variant: 'secondary', size: 'lg' })}>
          {t('Search')}
        </button>
      </form>
      {records === null ? null : records.length > 0 ? (
        <ul className="grid" data-testid="record-search-hits">
          {records.map((record) => (
            <RecordLine key={record.id} t={t} record={record}>
              {children(record)}
            </RecordLine>
          ))}
        </ul>
      ) : (
        <p className="text-ui" data-testid="record-search-empty">
          {t('No record has this name.')}{' '}
          <Link href="/admin/archive/people" className="link inline-flex min-h-11 items-center">
            {t('Enter a new record')}
          </Link>
        </p>
      )}
    </div>
  );
}
