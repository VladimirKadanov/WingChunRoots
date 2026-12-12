// "Parts of the system" (owner decision 2026-12-12, docs/adr/0095-part-links.md): a weapon or a form
// this person learned from, or taught to, another public person, apart from the lineage. Two masters
// can each have taught the other (Wing Chun one way, the long pole the other); the lineage sections
// above show the whole system only. A Server Component: no JavaScript.

import Link from 'next/link';

import { LatinName } from '@/components/lineage/person-name';
import type { ProfilePartsDto } from '@/server/dto/public';

type Part = ProfilePartsDto['learned'][number];

const CERTAINTY: Record<Part['certainty'], string> = {
  documented: 'Documented',
  traditional: 'Traditional account',
  disputed: 'Disputed by historians',
};

function yearsText(part: Part): string | null {
  if (part.fromYear === null) return null;
  if (part.toYear === null || part.toYear === part.fromYear) return String(part.fromYear);
  return `${part.fromYear}–${part.toYear}`;
}

function PartList({ parts, word, label }: { parts: Part[]; word: 'from' | 'to'; label: string }) {
  return (
    <ul className="grid gap-2" aria-label={label}>
      {parts.map((part) => {
        const years = yearsText(part);
        return (
          <li key={part.id} className="grid gap-0.5">
            <p className="flex flex-wrap items-center gap-x-1.5">
              <span className="font-semibold">{part.part}</span> <span>{word}</span>{' '}
              <Link href={`/people/${part.person.slug}`} prefetch={false} className="link inline-flex min-h-11 items-center">
                <LatinName name={part.person.displayName} />
              </Link>
            </p>
            <p className="text-sm text-fg-muted">
              {[years, CERTAINTY[part.certainty], part.publicSource ? `According to ${part.publicSource}` : null].filter(Boolean).join(' · ')}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

export function ProfileParts({ parts, name }: { parts: ProfilePartsDto; name: string }) {
  if (parts.learned.length === 0 && parts.taught.length === 0) return null;
  return (
    <section aria-labelledby="parts-heading" className="grid gap-4 border-t border-border-subtle pt-6" data-testid="profile-parts">
      <h2 id="parts-heading" className="font-display text-2xl">
        Parts of the system
      </h2>
      <p className="max-w-[60ch] text-sm text-fg-muted">A weapon or a form taught apart from the lineage. The lineage tree shows the whole system only.</p>
      {parts.learned.length > 0 ? (
        <div className="grid gap-2">
          <h3 className="font-semibold">Learned</h3>
          <PartList parts={parts.learned} word="from" label={`Parts ${name} learned`} />
        </div>
      ) : null}
      {parts.taught.length > 0 ? (
        <div className="grid gap-2">
          <h3 className="font-semibold">Taught</h3>
          <PartList parts={parts.taught} word="to" label={`Parts ${name} taught`} />
        </div>
      ) : null}
    </section>
  );
}
