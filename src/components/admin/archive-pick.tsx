'use client';

// "Find by name" beside a teacher, student or record field of the archive editor (walkthrough
// 2026-12-11, docs/adr/0093-archive-walkthrough.md): the staff search (archiveEditor.search, every
// record, public or not, by any spelling) in a small panel under the field, in the control panel's
// language. Choosing a result writes the record's address into the field, which stays a plain text
// field that the form posts as before (so it works without JavaScript, and a typed name or address
// still works). It replaces the site's search palette here, which finds public records only.

import { useEffect, useId, useRef, useState } from 'react';

import { useAdminT } from '@/components/admin/i18n/client';
import { SearchIcon } from '@/components/icons';
import { buttonVariants } from '@/components/ui/button-variants';

interface Hit {
  id: string;
  slug: string;
  name: { value: string; lang: string };
  original: { value: string; lang: string } | null;
  lifeStatus: 'living' | 'deceased' | 'unknown';
  stewardship: 'self' | 'platform' | 'unclaimed';
  shown: boolean;
  dates: string | null;
}

const DELAY_MS = 250;

export function ArchivePick({ inputId, label }: { inputId: string; label: string }) {
  const t = useAdminT();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [status, setStatus] = useState<'idle' | 'loading' | 'none' | 'failed'>('idle');
  const [chosen, setChosen] = useState<string | null>(null);
  const request = useRef(0);
  const box = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) box.current?.focus();
  }, [open]);

  useEffect(() => {
    const q = query.trim();
    if (!open || q.length < 2) return;
    const ticket = ++request.current;
    const timer = window.setTimeout(async () => {
      setStatus('loading');
      try {
        // oRPC's wire format ({ json: input } -> { json: output }), as the city field.
        const response = await fetch('/api/rpc/archiveEditor/search', {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({ json: { q } }),
        });
        if (!response.ok) throw new Error(String(response.status));
        const body = ((await response.json()) as { json: { records: Hit[] } }).json;
        if (ticket !== request.current) return;
        setHits(body.records);
        setStatus(body.records.length > 0 ? 'idle' : 'none');
      } catch {
        if (ticket === request.current) setStatus('failed');
      }
    }, DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [open, query]);

  const choose = (hit: Hit) => {
    const input = document.getElementById(inputId);
    if (input instanceof HTMLInputElement) {
      input.value = hit.slug;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    }
    setChosen(hit.name.value);
    setOpen(false);
  };
  const shownHits = query.trim().length < 2 ? [] : hits;

  return (
    <div className="grid justify-items-start gap-1.5">
      <button type="button" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((now) => !now)} className={buttonVariants({ variant: 'secondary' })} data-testid="archive-pick">
        <SearchIcon />
        {t('Find by name')}
      </button>
      <p role="status" className="text-sm text-fg-muted" data-testid="archive-pick-chosen">
        {chosen ? <span translate="no">{t('Chosen: {name}', { name: chosen })}</span> : null}
      </p>
      {open ? (
        <div id={panelId} role="group" aria-label={label} className="grid w-full gap-2 rounded-sm border border-border-strong bg-surface-1 p-3" data-testid="archive-pick-panel">
          <label className="grid gap-1 text-sm font-semibold">
            {label}
            <input
              ref={box}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                // Enter here searches; it never posts the form around the panel.
                if (event.key === 'Enter') event.preventDefault();
                if (event.key === 'Escape') setOpen(false);
              }}
              maxLength={200}
              autoComplete="off"
              className="block min-h-12 w-full min-w-0 rounded-sm border border-border-strong bg-surface-1 px-3 text-field font-normal text-fg hover:border-fg-muted focus-visible:border-fg"
            />
          </label>
          <p className="text-sm text-fg-muted" aria-live="polite">
            {query.trim().length < 2
              ? t('Type the name in any spelling. Every record of the archive is found, shown on the public pages or not.')
              : status === 'loading'
                ? t('Searching…')
                : status === 'none'
                  ? t('No record matches. Close this and type the name in the field: the form can create the record with the link.')
                  : status === 'failed'
                    ? t('The search did not answer. Type the name or the address in the field instead.')
                    : null}
          </p>
          {shownHits.length > 0 ? (
            <ul className="grid">
              {shownHits.map((hit) => (
                <li key={hit.id} className="border-t border-border-subtle">
                  {hit.stewardship === 'self' ? (
                    <span className="grid min-h-11 content-center py-1 text-fg-muted">
                      <span translate="no">{hit.name.value}</span>
                      <span className="text-sm">{t('Member’s own record: its links are not entered here.')}</span>
                    </span>
                  ) : (
                    <button type="button" onClick={() => choose(hit)} className="grid min-h-11 w-full content-center gap-0.5 rounded-sm px-1 py-1 text-left hover:bg-surface-2" data-testid="archive-pick-hit">
                      <span className="flex flex-wrap items-baseline gap-x-2">
                        <span className="font-semibold" lang={hit.name.lang} translate="no">
                          {hit.name.value}
                        </span>
                        {hit.original ? (
                          <span lang={hit.original.lang} translate="no">
                            {hit.original.value}
                          </span>
                        ) : null}
                      </span>
                      <span className="text-sm text-fg-muted">
                        {[hit.dates, hit.lifeStatus === 'deceased' ? t('Deceased') : hit.lifeStatus === 'living' ? t('Living') : t('Life status not known'), hit.shown ? t('Public') : t('Hidden')].filter(Boolean).join(' · ')}
                      </span>
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
