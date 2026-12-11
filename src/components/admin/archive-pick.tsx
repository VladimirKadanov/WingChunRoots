'use client';

// "Find by name" beside a teacher or student field of the archive editor (walkthrough 2026-12-11,
// docs/adr/0093-archive-walkthrough.md): the staff search (archiveEditor.search, every record,
// public or not, by any spelling) in a small panel under the field. Choosing a result writes the
// record's address into the field, which stays a plain text field that the form posts as before
// (so it works without JavaScript, and a typed name or address still works). It replaces the
// site's search palette here, which finds public records only. The words come from the server
// page in the control panel's language and the panel's code loads on the first press, so the
// archive routes stay within their JavaScript budget.

import { lazy, Suspense, useId, useState } from 'react';

import { SearchIcon } from '@/components/icons';
import { buttonVariants } from '@/components/ui/button-variants';

export interface ArchivePickWords {
  find: string;
  /** "Chosen: {name}". */
  chosen: string;
  label: string;
  hint: string;
  searching: string;
  none: string;
  failed: string;
  member: string;
  deceased: string;
  living: string;
  unknown: string;
  shown: string;
  hidden: string;
}

const Panel = lazy(() => import('./archive-pick-panel'));

export function ArchivePick({ inputId, words }: { inputId: string; words: ArchivePickWords }) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  return (
    <div className="grid justify-items-start gap-1.5">
      <button type="button" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((now) => !now)} className={buttonVariants({ variant: 'secondary' })} data-testid="archive-pick">
        <SearchIcon />
        {words.find}
      </button>
      <p role="status" className="text-sm text-fg-muted" data-testid="archive-pick-chosen">
        {chosen ? <span translate="no">{words.chosen.replace('{name}', chosen)}</span> : null}
      </p>
      {open ? (
        <Suspense fallback={null}>
          <Panel
            id={panelId}
            inputId={inputId}
            words={words}
            onChosen={(name) => {
              setChosen(name);
              setOpen(false);
            }}
            onClose={() => setOpen(false)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
