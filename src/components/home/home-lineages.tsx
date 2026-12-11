// The home page's "Lineages on the record" (owner decision 2026-12-11, ADR 0093: no demo content,
// the page shows what the database holds): every public lineage with its root and the number of
// people on the public record, from lineage.start, the same public DTO as /explore. The home page
// stays prerendered: this part reads per request and streams in behind <Suspense>. With no public
// lineage yet, or when the read fails, the section is not drawn.

import Link from 'next/link';
import { headers } from 'next/headers';
import { connection } from 'next/server';

import { ArrowRightIcon } from '@/components/icons';
import { getRequestPrincipal } from '@/server/auth/web';
import type { ExploreStartDto } from '@/server/dto/explore';
import { serverClient } from '@/server/rpc/server';

/** The most lineages the home page lists; /explore has all of them. */
export const HOME_LINEAGES = 6;

export async function HomeLineages() {
  await connection();
  let starts: ExploreStartDto | null = null;
  try {
    starts = await serverClient(await headers(), await getRequestPrincipal()).lineage.start();
  } catch (error) {
    console.error(`[home] the lineages could not be loaded: ${error instanceof Error ? error.name : 'unknown'}`);
  }
  if (!starts || starts.lineages.length === 0) return null;
  const shown = starts.lineages.slice(0, HOME_LINEAGES);
  return (
    <section aria-labelledby="lineages-heading" className="border-t border-border-subtle py-section md:py-section-desktop" data-testid="home-lineages">
      <div className="mb-6 grid max-w-[62ch] gap-2.5">
        <p className="eyebrow">On the record</p>
        <h2 id="lineages-heading" className="font-display text-section">
          Lineages on the record
        </h2>
        <p className="text-base text-fg-muted">Each lineage starts from its earliest recorded teacher. Open one to see who taught whom.</p>
      </div>
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2 xl:grid-cols-3">
        {shown.map((lineage) => (
          <li key={lineage.id} className="grid min-w-0 content-start gap-2 rounded-sm border border-border-subtle bg-surface-1 p-4">
            <h3 className="font-display text-xl [overflow-wrap:anywhere]" translate="no">
              {lineage.name}
            </h3>
            <p className="text-sm text-fg-muted">
              Root:{' '}
              <Link href={`/people/${lineage.root.slug}`} className="link inline-flex min-h-11 items-center">
                <span lang="und-Latn" translate="no">{lineage.root.displayName}</span>
              </Link>
              {' · '}
              {lineage.people} {lineage.people === 1 ? 'person' : 'people'} on the public record
            </p>
            <Link href={`/explore?focus=${lineage.root.id}&lineage=${lineage.id}`} className="link inline-flex min-h-11 items-center gap-1.5 justify-self-start text-sm">
              <span>
                Explore <span translate="no">{lineage.name}</span>
              </span>
              <ArrowRightIcon size={16} />
            </Link>
          </li>
        ))}
      </ul>
      {starts.lineages.length > shown.length ? (
        <p className="mt-4">
          <Link href="/explore" className="link inline-flex min-h-11 items-center gap-1.5 text-sm">
            All {starts.lineages.length} lineages
            <ArrowRightIcon size={16} />
          </Link>
        </p>
      ) : null}
    </section>
  );
}
