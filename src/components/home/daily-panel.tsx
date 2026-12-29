'use client';

// The frame of the home page's daily panel (docs/adr/0107-home-daily-picks.md): the tabs, the
// pause button and the turning from one pick to the next. The picks themselves are server-rendered
// (daily-picks.tsx) and passed in, so this island carries no data and no markup of theirs.
//
// The panels lie on top of each other in one grid cell, so the frame is as tall as the tallest and
// nothing below it moves when they turn. It turns every 8 seconds, holds while the pointer or the
// focus is on it or the page is in the background, stops for good at the visitor's first own choice,
// and never starts by itself under reduced motion (WCAG 2.2.2).

import { type ReactNode, useEffect, useRef, useState } from 'react';

import { useMediaQuery } from '@/components/ui/use-media-query';
import { cx } from '@/lib/cx';

const TURN_MS = 8_000;

export interface DailyTab {
  id: 'lineage' | 'sifu' | 'student';
  /** The tab's word. */
  label: string;
  /** The line above the tabs while it is shown. */
  heading: string;
  panel: ReactNode;
}

export function DailyPanel({ tabs, start, date, children }: { tabs: DailyTab[]; start: DailyTab['id']; date: ReactNode; children: ReactNode }) {
  const [current, setCurrent] = useState<DailyTab['id']>(start);
  // null: the visitor has not said; it turns unless they asked their system for less motion.
  const [choice, setChoice] = useState<boolean | null>(null);
  const still = useMediaQuery('(prefers-reduced-motion: reduce)');
  const playing = tabs.length > 1 && (choice ?? !still);
  const held = useRef(false);

  useEffect(() => {
    if (!playing) return;
    const order = tabs.map((t) => t.id);
    const timer = setInterval(() => {
      if (held.current || document.hidden) return;
      setCurrent((c) => order[(order.indexOf(c) + 1) % order.length]!);
    }, TURN_MS);
    return () => clearInterval(timer);
  }, [playing, tabs]);

  const shown = tabs.find((t) => t.id === current) ?? tabs[0]!;
  return (
    <section
      aria-label="Today on the record"
      data-testid="home-daily"
      data-shown={shown.id}
      className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-4"
      onPointerEnter={() => {
        held.current = true;
      }}
      onPointerLeave={() => {
        held.current = false;
      }}
      onFocus={() => {
        held.current = true;
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) held.current = false;
      }}
    >
      <p className="flex items-baseline justify-between gap-3">
        <span className="eyebrow" data-testid="home-daily-heading">
          {shown.heading}
        </span>
        <span className="text-sm text-fg-subtle">{date}</span>
      </p>
      <div className="flex border-b border-border-subtle">
        <div role="group" aria-label="Show" className="flex min-w-0 flex-1">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={t.id === shown.id}
              onClick={() => {
                setCurrent(t.id);
                setChoice(false);
              }}
              className={cx(
                '-mb-px min-h-11 min-w-0 flex-1 border-b-2 px-1 text-ui hover:text-fg',
                t.id === shown.id ? 'border-fg font-semibold text-fg' : 'border-transparent font-medium text-fg-muted',
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
        {tabs.length > 1 ? (
          <button
            type="button"
            onClick={() => {
              // Asked to play: the focus and the pointer resting on this button do not hold it.
              held.current = false;
              setChoice(!playing);
            }}
            aria-label={playing ? 'Pause the rotation' : 'Play the rotation'}
            className="grid size-11 shrink-0 place-items-center text-fg-muted hover:text-fg"
          >
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
              <path d={playing ? 'M4 3h3v10H4zM9 3h3v10H9z' : 'M4 2.5l9 5.5-9 5.5z'} />
            </svg>
          </button>
        ) : null}
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)]">
        {tabs.map((t) => (
          <div key={t.id} data-daily={t.id} className={cx('min-w-0 [grid-area:1/1]', 'transition-[opacity,visibility] duration-(--duration-base)', t.id !== shown.id && 'invisible opacity-0')}>
            {t.panel}
          </div>
        ))}
      </div>
      {children}
    </section>
  );
}
