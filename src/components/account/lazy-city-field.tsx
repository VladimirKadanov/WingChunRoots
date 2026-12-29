'use client';
// No React Compiler memoisation: small, and on pages at their script budget (plan §5.8 (c)).
'use no memo';

// The city type-ahead, loaded after hydration (role replay 2026-11-25, P2-12): a form's first
// JavaScript keeps only its select of the large cities, which stays on the page (the `fallback`)
// until the type-ahead's module arrives, and without JavaScript. React.lazy as for the pin picker
// (src/app/dashboard/schools/school-form.tsx): the route budget (ADR 0014).

import { type ComponentProps, lazy, type ReactNode, Suspense } from 'react';

import { useHydrated } from './fields';
import { MissingCityLink } from './missing-city-link';

// Fetched as soon as this module runs in the browser (before the form hydrates), so the swap from
// the select comes as early as it can.
const load = () => import('./city-field').then((m) => ({ default: m.CityField }));
const early = typeof window === 'undefined' ? null : load();
const CityField = lazy(() => early ?? load());

/** One hint, with the room of the longer of the two: see LazyCityField. */
const sized = (shown: ReactNode, other: ReactNode) => (
  <span className="grid *:[grid-area:1/1]">
    <span>{shown}</span>
    <span className="invisible">{other}</span>
  </span>
);

/**
 * The swap must not change the field's height: it comes just as the page looks ready, and a button
 * below that moves between a finger's press and its release gets no click, so nothing is sent (the
 * iPhone runs of e2e/m07-search.spec.ts, 2026-12-28 and 29). So both fields draw the same lines: the
 * label, the 48 px control, a hint with the room of both hints, and "My city is missing" on a line of
 * its own. `fallback` draws the select with the hint it is given; `listed` is that hint's text.
 */
export function LazyCityField({
  fallback,
  listed,
  hint,
  ...props
}: ComponentProps<typeof CityField> & { listed: ReactNode; fallback: (hint: ReactNode) => ReactNode }) {
  const hydrated = useHydrated();
  const select = fallback(
    <span className="grid justify-items-start gap-1.5">
      {sized(listed, hint)}
      <MissingCityLink next={props.next} countryCode={props.countryCode} />
    </span>,
  );
  if (!hydrated) return select;
  return (
    <Suspense fallback={select}>
      <CityField {...props} hint={sized(hint, listed)} />
    </Suspense>
  );
}
