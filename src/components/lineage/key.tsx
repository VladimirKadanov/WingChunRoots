// The key of the lineage screens (plan §4.6; milestone M04): the shared ink Legend with the
// states this page draws and nothing else. The dotted "?" state is only ever a request here,
// which only its two participants see (DEFAULT D03), so these screens name it "Pending"; the
// same seal reads "Unconfirmed" where it marks a mention nobody has claimed (ADR 0006).
// It sits in the page's rail (person-layout.tsx): a compact row under the header on a phone, the
// states with their descriptions in the sticky side column from 1280 px, so it is always in view.
// Where routes of descent are drawn, it also explains the marks on a route (`marks`, final check,
// screens-4): the founder's square, the filled dot of the living and the ring.
// Phone review 2026-11 (ADR 0053): below 1280 px it folds behind "What the lines mean" (a
// <details>, no script); each row says its state in words as well, so nothing needs it open.

import { Legend, legendKinds, type LegendWording } from '@/components/ink/legend';
import type { LinkKind } from '@/components/ink/link-stroke';
import { ChevronDownIcon } from '@/components/icons';
import { cx } from '@/lib/cx';
import { ROUTE_MARK_LABELS, RouteMark, type RouteMarkKind } from './routes-of-descent';

export const LINEAGE_WORDING: Partial<Record<LinkKind, LegendWording>> = {
  // Staging test 2026-12-29: a row says "Documented" for the archive's links, drawn with the same line.
  verified: { label: 'Verified or documented', description: 'Confirmed by the people themselves or by reviewers, or recorded by the archive from the sources it names.' },
  unconfirmed: { label: 'Pending', description: 'A request the teacher has not answered. Only the two people in it can see it.' },
};

export function LineageKey({
  kinds,
  marks = [],
  className,
}: {
  kinds: Iterable<LinkKind>;
  /** The marks the page's routes of descent draw (routeMarks), in that order. */
  marks?: readonly RouteMarkKind[];
  className?: string;
}) {
  const list = legendKinds(kinds);
  if (list.length === 0 && marks.length === 0) return null;
  return (
    <details className={cx('key-disclosure group/key', className)} data-testid="lineage-key">
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-sm font-semibold select-none [&::-webkit-details-marker]:hidden">
        What the lines mean
        <ChevronDownIcon size={16} className="transition-transform group-open/key:rotate-180 motion-reduce:transition-none" />
      </summary>
    <section aria-labelledby="key-heading" className="grid gap-2 max-xl:mt-2 xl:gap-3">
      <h2 id="key-heading" className="eyebrow">
        Key
      </h2>
      {list.length > 0 ? <Legend kinds={list} labels={LINEAGE_WORDING} layout="adaptive" descriptions="xl" /> : null}
      {marks.length > 0 ? (
        <div className="grid gap-1 xl:gap-2">
          <p id="key-marks-heading" className="text-sm text-fg-muted">
            Marks on a route
          </p>
          <ul aria-labelledby="key-marks-heading" className="flex flex-wrap gap-x-5 gap-y-2 xl:grid xl:gap-2">
            {marks.map((mark) => (
              <li key={mark} className="flex items-center gap-2">
                <span className="grid w-[34px] place-items-center">
                  <RouteMark mark={mark} />
                </span>
                <span className="text-sm font-semibold text-fg">{ROUTE_MARK_LABELS[mark]}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
    </details>
  );
}
