// The home page's first screen (redesign of 2026-12-29, docs/adr/0107-home-daily-picks.md): the claim,
// the page's one search and the ways in, beside the daily panel. On phones and tablets the panel
// follows the search and the ways in come further down the page (HomeDoors there). Everything but
// the panel is static: the panel streams in through its own <Suspense> (page.tsx).

import Link from 'next/link';
import type { ComponentType, ReactNode } from 'react';

import { ArrowRightIcon, BookIcon, LineageIcon, PinIcon } from '@/components/icons';
import { cx } from '@/lib/cx';
import { HomeSearch } from './home-search';

const DOORS: { href: string; icon: ComponentType<{ size?: number; className?: string }>; title: string; text: string; testId: string }[] = [
  { href: '/schools', icon: PinIcon, title: 'Schools on the map', text: 'Halls and classes, city by city', testId: 'home-hero-schools' },
  { href: '/explore', icon: LineageIcon, title: 'Explore the lineages', text: 'The graph and the list of every verified line', testId: 'home-explore' },
  // Owner request 2026-12-27: the Library is a rail item only, so phones reach it from here.
  { href: '/library', icon: BookIcon, title: 'Library', text: 'Books and articles about the people in the lineages', testId: 'home-library' },
];

/** The other ways into the record, one row each. */
export function HomeDoors({ className }: { className?: string }) {
  return (
    <ul className={cx('border-b border-border-subtle', className)}>
      {DOORS.map(({ href, icon: Icon, title, text, testId }) => (
        <li key={href} className="border-t border-border-subtle">
          <Link href={href} data-testid={testId} className="group flex min-h-18 items-center gap-4 py-2.5 text-fg">
            <Icon size={24} className="shrink-0 text-fg-muted" />
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="font-display text-lg group-hover:underline">{title}</span>
              <span className="text-sm text-fg-muted">{text}</span>
            </span>
            <ArrowRightIcon size={18} className="shrink-0 text-fg-subtle" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function HomeHero({ heading, lede, panel }: { heading: ReactNode; lede: ReactNode; panel: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-y-7 pb-9 md:gap-y-9 md:pb-14 xl:grid-cols-[minmax(0,1fr)_28rem] xl:gap-x-12 2xl:grid-cols-[minmax(0,1fr)_30rem] 2xl:gap-x-16">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-6">
        {/* A size container: the headline (text-hero) never outgrows this column (tokens.ts). */}
        <div className="@container">{heading}</div>
        <div className="hidden md:block">{lede}</div>
        {/* The page's one search (owner request 2026-12-29); the menu keeps its own field here, as on
            every page (2026-12-30). Both, and Ctrl/⌘+K, open the same palette. */}
        <search className="max-w-[40rem] xl:max-w-none">
          <HomeSearch />
          <p className="mt-2.5 text-sm text-fg-subtle">Type a name in any script, a school, an event or a city.</p>
        </search>
        <HomeDoors className="hidden xl:block" />
      </div>
      <div className="max-w-[40rem] min-w-0 border-t border-border-subtle pt-5 xl:max-w-none xl:border-t-0 xl:border-l xl:pt-1.5 xl:pl-8">{panel}</div>
    </div>
  );
}
