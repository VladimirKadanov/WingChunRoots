'use client';

// The living lineage of the home page: an ink spine of one line of a real public lineage (journey
// review 2026-11-26, P1-4; ADR 0078: lineage.home, each name a link to the profile) and the
// record's search (the search palette). With no public lineage yet there is no line, and the
// example searches are names of the line shown (owner decision 2026-12-11, ADR 0093). Untraced, the line is a pencil draft: thin strokes in
// the solid dimmed tone that keep each link's pattern, with ghost seals (plan §4.7). Tapping a
// row (or "Trace this hall's line" further down) traces the line from the
// founder to that person: the strokes ink in at full weight one generation at a time and each
// seal is pressed in its state's colour after its stroke, within one second and only after a
// tap (plan §5.8 (e)). The rows beyond the traced person stay in the draft and take the dimmed
// text tones. "Back to <name>" returns to the previous person (Constellation's trail chip).
//
// On phones and tablets the search and "Find a school" come straight after the headline (P1-4:
// what a visitor came to do first), and the line follows them. From 1280 px the line has a
// column of its own, wide enough that each name and its original stay on one line (so the rows
// keep the even height the server draws the spine for), beside the headline and the search.

import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRightIcon } from '@/components/icons';
import { openSearch } from '@/components/shell/search-trigger';
import { HomeSearch } from './home-search';
import { InkShapeSvg } from '@/components/ink/link-stroke';
import { Seal } from '@/components/ink/seal';
import { SEAL_DELAY, evenRows, inkStep, spineGeometry } from '@/components/ink/spine';
import { TrailChip } from '@/components/ui/trail-chip';
import { linkStyles } from '@/design/tokens';
import { cx } from '@/lib/cx';
import type { HeroLine } from './demo-lineage';
import { Name, PersonName } from './names';
import { ROW_TONES, TRACE_LINE_EVENT, type TraceLineDetail } from './trace-line';

/** Row height at every width (min-h-16), so the spine drawn on the server matches the rows. */
const ROW = 64;
const NODE_OFFSET = 12;
/** Example searches: names of the line on screen, in Latin letters and in their own script. */
export function tryTerms(line: HeroLine): string[] {
  const latin = line.people.slice(0, 2).map((p) => p.name);
  const original = line.people.find((p) => p.original)?.original?.text;
  return [...new Set([...latin, ...(original ? [original] : [])])];
}
/** "3 verified, 1 under review": the links of a line by their state, in words. */
function stateParts(states: readonly HeroLine['states'][number][]): string[] {
  const verified = states.filter((s) => s === 'verified').length;
  const review = states.filter((s) => s === 'under_review').length;
  const disputed = states.filter((s) => s === 'arbitration').length;
  const parts = [`${verified} verified`];
  if (review) parts.push(`${review} under review`);
  if (disputed) parts.push(`${disputed} disputed`);
  return parts;
}

function traceSummary(line: HeroLine, focus: number): ReactNode {
  const person = line.people[focus]!;
  if (focus === 0)
    return person.startYear !== null ? (
      <>
        <Name>{person.name}</Name> founded the line in {person.startYear}.
      </>
    ) : (
      <>
        <Name>{person.name}</Name> is the line’s earliest recorded teacher.
      </>
    );
  const links = line.states.slice(0, focus);
  return (
    <>
      Traced from <Name>{line.people[0]!.name}</Name> to <Name>{person.name}</Name>: {links.length}{' '}
      {links.length === 1 ? 'link' : 'links'}, {stateParts(links).join(', ')}.
    </>
  );
}

/** Where each person's node sits: level with the first line of the name, measured per row. */
function measureRows(list: HTMLOListElement): { ys: number[]; height: number } {
  const ys = [...list.querySelectorAll<HTMLElement>('[data-row]')].map((row) => {
    const name = row.querySelector<HTMLElement>('[data-name]');
    const lineHeight = name ? Number.parseFloat(getComputedStyle(name).lineHeight) || 0 : 0;
    return Math.round(row.offsetTop + Math.max(NODE_OFFSET, lineHeight / 2 + 1));
  });
  return { ys, height: list.offsetHeight };
}

const LOADING: HeroLine = { people: [], states: [], words: [], caption: '', demo: false };

export function LivingLine({ heading, lede, line: given, actions }: { heading: ReactNode; lede: ReactNode; line: HeroLine | null; actions?: ReactNode }) {
  // null: the line is still loading (HeroFallback); the headline and the search are already there.
  const line = given ?? LOADING;
  const examples = tryTerms(line);
  const people = line.people;
  const [trail, setTrail] = useState<number[]>([]);
  const [run, setRun] = useState(0);
  const [rowsAt, setRowsAt] = useState(() => evenRows(people.length, ROW, NODE_OFFSET));
  const rows = useRef<(HTMLButtonElement | null)[]>([]);
  const list = useRef<HTMLOListElement>(null);
  const figure = useRef<HTMLElement>(null);
  const searchId = useId();

  const focus = trail.length ? trail[trail.length - 1]! : null;
  const previous = trail.length > 1 ? trail[trail.length - 2]! : null;
  const step = inkStep(focus ?? 0);
  const geometry = people.length > 0 ? spineGeometry(line.states, rowsAt.ys, rowsAt.height) : null;

  const trace = (index: number, moveFocus = false) => {
    setTrail((t) => (t[t.length - 1] === index ? t : [...t, index].slice(-12)));
    setRun((r) => r + 1);
    if (moveFocus) {
      const row = rows.current[index];
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: 'nearest' });
    }
  };

  // Rows grow with the reader's text size and wrap on narrow phones: the spine follows them.
  useLayoutEffect(() => {
    const el = list.current;
    if (!el || typeof ResizeObserver !== 'function') return;
    const update = () => {
      const next = measureRows(el);
      setRowsAt((current) =>
        current.height === next.height && current.ys.every((y, i) => y === next.ys[i]) ? current : next,
      );
    };
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // "Trace this hall's line" elsewhere on the page.
  const onTraceRequest = useEffectEvent((event: Event) => {
    const index = Math.min((event as CustomEvent<TraceLineDetail>).detail?.index ?? people.length - 1, people.length - 1);
    figure.current?.scrollIntoView({ block: 'start' });
    trace(index, true);
  });
  useEffect(() => {
    window.addEventListener(TRACE_LINE_EVENT, onTraceRequest);
    return () => window.removeEventListener(TRACE_LINE_EVENT, onTraceRequest);
  }, []);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-y-7 pb-9 [grid-template-areas:'head'_'search'_'line'] md:gap-y-9 md:pb-14 xl:grid-cols-[minmax(0,1fr)_28rem] xl:grid-rows-[auto_1fr] xl:gap-x-12 xl:gap-y-0 2xl:grid-cols-[minmax(0,1fr)_30rem] 2xl:gap-x-16 xl:[grid-template-areas:'head_line'_'search_line']">
      {/* A size container: the headline (text-hero) never outgrows this column (tokens.ts). */}
      <div className="@container [grid-area:head]">{heading}</div>

      <div className="max-w-[40rem] border-t border-border-subtle pt-6 [grid-area:search] xl:max-w-none xl:border-t-0 xl:pt-5">
        {lede}
        {/* The record's own search (owner request 2026-11-02): it opens the search palette, the
            same as "Find a name" and Ctrl/⌘+K, over every public person and school. */}
        <search className="mt-6">
          <HomeSearch />
          <p className="mt-2 text-sm text-fg-subtle">
            Searches everyone on the record by name: Latin letters, Chinese characters, Cyrillic, Jyutping or pinyin.
          </p>
          {examples.length > 0 ? (
          <p className="mt-1.5 flex flex-wrap items-center gap-x-1 text-sm text-fg-subtle" data-testid="home-try">
            <span className="mr-1">Try</span>
            {examples.map((term) => (
              <button
                key={term}
                type="button"
                onClick={() => openSearch(term)}
                className="min-h-11 px-1.5 text-fg-muted underline decoration-border-strong underline-offset-[5px] hover:text-fg hover:decoration-current"
              >
                <span lang={/[㐀-鿿]/.test(term) ? 'zh-Hant' : /[Ѐ-ӿ]/.test(term) ? 'bg' : /\d/.test(term) ? 'yue-Latn' : 'en'} translate="no">
                  {term}
                </span>
              </button>
            ))}
          </p>
          ) : null}
        </search>
        {actions}
      </div>

      {geometry ? (
      <figure
        ref={figure}
        id="demo-line"
        className="max-w-[40rem] scroll-mt-4 [grid-area:line] xl:row-span-2 xl:max-w-none xl:border-l xl:border-border-subtle xl:pt-1.5 xl:pl-8"
        aria-labelledby={`${searchId}-cap`}
      >
        <figcaption id={`${searchId}-cap`} className="mb-4 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="font-display text-lg" translate={line.demo ? undefined : 'no'}>
            {line.caption}
          </span>
          <span className="eyebrow">
            {[`${people.length} people`, ...stateParts(line.states).map((part, i) => (i === 0 ? part.replace(' verified', ' links verified') : part))].join(' · ')}
          </span>
        </figcaption>

        <div className="relative">
          {/* In the rows' second column (left-16 = 4rem, after the year), which grows with the
              text like the columns do, so the spine never runs into the names at 150 % text. */}
          <svg
            className="pointer-events-none absolute top-0 left-16 z-10 overflow-visible text-fg"
            width={44}
            height={geometry.height}
            viewBox={`0 0 44 ${geometry.height}`}
            aria-hidden="true"
            data-traced={focus ?? 'none'}
          >
            {/* The pencil draft: every link, thin, in the solid dimmed tone, with ghost seals. */}
            <g data-layer="draft" style={{ color: 'var(--dim-stroke)' }}>
              {geometry.segments.map((segment) => (
                <InkShapeSvg key={segment.index} shape={segment.draft} />
              ))}
            </g>
            {geometry.segments.map((segment) => (
              <g key={`ghost-${segment.index}`} data-ghost-seal={segment.index} transform={`translate(${segment.seal.x} ${segment.seal.y})`}>
                <Seal kind={linkStyles[segment.state].seal} size={13} tone="dim" />
              </g>
            ))}

            {/* The traced path, inked over the draft (re-keyed per tap so it inks in again). */}
            <g key={run} data-layer="ink">
              {geometry.segments
                .filter((segment) => focus !== null && segment.index < focus)
                .map((segment) => (
                  <g key={segment.index}>
                    <g
                      data-state={segment.state}
                      className="animate-ink-draw"
                      style={{
                        color: `var(--${linkStyles[segment.state].strokeColor})`,
                        animationDelay: `${segment.index * step}ms`,
                      }}
                    >
                      <InkShapeSvg shape={segment.shape} />
                    </g>
                    <g transform={`translate(${segment.seal.x} ${segment.seal.y})`}>
                      <g className="animate-seal-press" style={{ animationDelay: `${segment.index * step + SEAL_DELAY}ms` }}>
                        <Seal kind={linkStyles[segment.state].seal} size={13} />
                      </g>
                    </g>
                  </g>
                ))}
            </g>

            {geometry.nodes.map((node) => {
              const person = people[node.index]!;
              const dimmed = focus !== null && node.index > focus;
              const color = dimmed ? 'var(--dim-stroke)' : 'var(--fg)';
              const ring =
                focus === node.index ? (
                  <circle key={`ring-${node.index}`} cx={node.x} cy={node.y} r={8.4} fill="none" stroke="var(--fg)" strokeWidth={1.6} />
                ) : null;
              if (node.index === 0) {
                // The founder's end cap (Transit Map): a terminus bar over a square chop.
                return (
                  <g key="founder" fill={color} data-node={0}>
                    <rect x={node.x - 9} y={node.y - 11} width={18} height={3} rx={1} />
                    <rect x={node.x - 6} y={node.y - 6} width={12} height={12} rx={1.5} transform={`rotate(4 ${node.x} ${node.y})`} />
                    {focus === 0 ? <rect x={node.x - 9} y={node.y - 9} width={18} height={18} rx={2} fill="none" stroke="var(--fg)" strokeWidth={1.6} /> : null}
                  </g>
                );
              }
              return (
                <g key={node.index} data-node={node.index}>
                  {ring}
                  {person.living ? (
                    <circle cx={node.x} cy={node.y} r={4.6} fill={color} />
                  ) : (
                    // Hollow, filled with the ground behind it: the current row is tinted (surface-1).
                    <circle cx={node.x} cy={node.y} r={4.4} fill={focus === node.index ? 'var(--surface-1)' : 'var(--bg)'} stroke={color} strokeWidth={1.6} />
                  )}
                </g>
              );
            })}
          </svg>

          <ol ref={list}>
            {people.map((person, i) => {
              const word = i > 0 ? line.words[i - 1]! : null;
              const tone = focus !== null && i > focus ? ROW_TONES.dimmed : ROW_TONES.active;
              const current = focus === i;
              return (
                <li
                  key={person.key}
                  data-row
                  className={cx(
                    // items-baseline: the year sits on the baseline of the name at every text size.
                    'relative grid min-h-16 grid-cols-[4rem_2.75rem_minmax(0,1fr)] content-start items-baseline rounded-sm pb-2 text-left transition-colors duration-(--duration-fast) hover:bg-surface-1',
                    // The traced person: an ink bar on the row's edge, a tint and a ring on the node.
                    current && 'bg-surface-1 before:absolute before:inset-y-1 before:left-0 before:w-[3px] before:rounded-full before:bg-fg',
                  )}
                >
                  {/* The whole row traces the line (a button under the text); on a real line the
                      name above it is a link to the profile (P1-4, ADR 0078), so the two never nest. */}
                  <button
                    ref={(el) => {
                      rows.current[i] = el;
                    }}
                    type="button"
                    aria-current={current ? 'true' : undefined}
                    aria-label={`${person.name}${word ? `, ${word} link from ${people[i - 1]!.name}` : ', founder'}. Trace the line to here.`}
                    onClick={() => trace(i)}
                    className="absolute inset-0 rounded-sm"
                  />
                  <span data-year="" className={cx('pointer-events-none relative pl-3 font-display text-base tabular', tone.year)}>
                    {person.startYear ?? '–'}
                  </span>
                  <span className="pointer-events-none relative col-start-3 flex min-w-0 flex-col pl-1">
                    {person.href ? (
                      <a
                        href={person.href}
                        // The padding makes a 44 px target without moving the row (the negative margin takes it back).
                        className="pointer-events-auto -my-[11px] self-start rounded-sm py-[11px] underline decoration-transparent underline-offset-4 hover:decoration-current"
                        data-profile-link=""
                      >
                        <PersonName
                          name={person.name}
                          original={person.original}
                          data-name
                          className={cx('font-display text-md leading-[1.22] sm:text-lg sm:leading-[1.22]', tone.name)}
                          originalClassName="max-sm:basis-full"
                        />
                      </a>
                    ) : (
                      <PersonName
                        name={person.name}
                        original={person.original}
                        data-name
                        // Phones: the original always on its own line under the name (no Cyrillic
                        // original fits beside its name at 320-399 px), so every row has the same
                        // height. From 640 px the original follows the name on its line.
                        className={cx('font-display text-md leading-[1.22] sm:text-lg sm:leading-[1.22]', tone.name)}
                        originalClassName="max-sm:basis-full"
                      />
                    )}
                    <span className="mt-1 text-caption text-fg-subtle uppercase">{person.meta}</span>
                  </span>
                </li>
              );
            })}
          </ol>
        </div>

        <div className="mt-2 flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-t border-dashed border-border-strong pt-2.5 text-sm text-fg-subtle">
          <p aria-live="polite" className="min-w-0 flex-1 basis-56">
            {focus === null
              ? 'Year each began training. The line is in pencil until you trace it: tap a name to ink it from the founder.'
              : traceSummary(line, focus)}
          </p>
          {previous !== null ? (
            <TrailChip
              name={people[previous]!.name}
              onClick={() => {
                setTrail((t) => t.slice(0, -1));
                setRun((r) => r + 1);
              }}
            />
          ) : null}
          {focus !== null ? (
            <button
              type="button"
              onClick={() => setTrail([])}
              className="inline-flex min-h-11 items-center rounded-sm px-2 text-sm font-semibold text-fg-muted underline decoration-border-strong underline-offset-4 hover:text-fg"
            >
              Clear
            </button>
          ) : null}
        </div>
        {line.explore ? (
          <p className="mt-1">
            <a href={line.explore.href} className="link inline-flex min-h-11 items-center gap-1.5 text-sm" data-testid="home-line-explore">
              <span>
                Explore <span translate="no">{line.explore.name}</span>
              </span>
              <ArrowRightIcon size={16} />
            </a>
          </p>
        ) : null}
      </figure>
      ) : given ? null : (
        <div
          className="grid min-h-64 max-w-[40rem] content-start [grid-area:line] xl:row-span-2 xl:max-w-none xl:border-l xl:border-border-subtle xl:pt-1.5 xl:pl-8"
          data-testid="home-line-loading"
        >
          <p className="text-sm text-fg-subtle">Loading a lineage from the record…</p>
        </div>
      )}
    </div>
  );
}
