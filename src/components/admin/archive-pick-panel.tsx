'use client';

// The panel of "Find by name" in the archive editor (./archive-pick.tsx), loaded on the first press.

import { useEffect, useRef, useState } from 'react';

import type { ArchivePickWords } from './archive-pick';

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

export default function ArchivePickPanel({ id, inputId, words, onChosen, onClose }: { id: string; inputId: string; words: ArchivePickWords; onChosen: (name: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [status, setStatus] = useState<'idle' | 'loading' | 'none' | 'failed'>('idle');
  const request = useRef(0);
  const box = useRef<HTMLInputElement>(null);

  useEffect(() => {
    box.current?.focus();
  }, []);

  useEffect(() => {
    const q = query.trim();
    const ticket = ++request.current;
    if (q.length < 2) return;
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
        if (ticket !== request.current) return;
        setHits([]);
        setStatus('failed');
      }
    }, DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  const choose = (hit: Hit) => {
    const input = document.getElementById(inputId);
    if (input instanceof HTMLInputElement) {
      input.value = hit.slug;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    }
    onChosen(hit.name.value);
  };
  const typed = query.trim().length >= 2;

  return (
    <div id={id} role="group" aria-label={words.label} className="grid w-full gap-2 rounded-sm border border-border-strong bg-surface-1 p-3" data-testid="archive-pick-panel">
      <label className="grid gap-1 text-sm font-semibold">
        {words.label}
        <input
          ref={box}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            // Enter here searches; it never posts the form around the panel.
            if (event.key === 'Enter') event.preventDefault();
            if (event.key === 'Escape') onClose();
          }}
          maxLength={200}
          autoComplete="off"
          className="block min-h-12 w-full min-w-0 rounded-sm border border-border-strong bg-surface-1 px-3 text-field font-normal text-fg hover:border-fg-muted focus-visible:border-fg"
        />
      </label>
      <p className="text-sm text-fg-muted" aria-live="polite">
        {!typed ? words.hint : status === 'loading' ? words.searching : status === 'none' ? words.none : status === 'failed' ? words.failed : null}
      </p>
      {typed && hits.length > 0 ? (
        <ul className="grid">
          {hits.map((hit) => (
            <li key={hit.id} className="border-t border-border-subtle">
              {hit.stewardship === 'self' ? (
                <span className="grid min-h-11 content-center py-1 text-fg-muted">
                  <span lang={hit.name.lang} translate="no">{hit.name.value}</span>
                  <span className="text-sm">{words.member}</span>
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
                    {[hit.dates, hit.lifeStatus === 'deceased' ? words.deceased : hit.lifeStatus === 'living' ? words.living : words.unknown, hit.shown ? words.shown : words.hidden].filter(Boolean).join(' · ')}
                  </span>
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
