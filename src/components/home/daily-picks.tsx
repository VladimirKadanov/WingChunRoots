// The home page's daily panel and "Earlier this week" (owner decision 2026-12-29,
// docs/adr/0107-home-daily-picks.md): the lineage, the Sifu and the student of the day with their
// photos, from lineage.home and home.picks, the public record only. Server Components; only the
// frame that turns them (daily-panel.tsx) hydrates. The home page stays prerendered: these parts
// read per request and stream in behind <Suspense>, DailyFallback keeping the panel's room.
//
// The rule of the draw is written under the panel, the odds of the paid plans included.

import { headers } from 'next/headers';
import Link from 'next/link';
import { connection } from 'next/server';
import { cache, type ReactNode } from 'react';

import { ArrowRightIcon } from '@/components/icons';
import { Seal } from '@/components/ink/seal';
import { monogram } from '@/components/lineage/monogram';
import { PersonAvatar } from '@/components/lineage/person-avatar';
import { relationStatus } from '@/components/lineage/status';
import { linkStyles } from '@/design/tokens';
import { cx } from '@/lib/cx';
import { getRequestPrincipal } from '@/server/auth/web';
import type { HomeLineDto, HomePersonDto, HomePicksDto } from '@/server/dto/home';
import type { PhotoDto } from '@/server/dto/public';
import { serverClient } from '@/server/rpc/server';
import { DailyPanel, type DailyTab } from './daily-panel';
import { chainLabel, countWord, personFacts, personMeta, shortPath } from './daily-text';
import { PersonName } from './names';

/** People of the lineage's line drawn in the panel, from its root down. */
const LINE_ROWS = 4;

/** Both answers of the page's daily parts, read once per request; null for one that failed. */
const readDaily = cache(async (): Promise<{ line: HomeLineDto | null; picks: HomePicksDto | null }> => {
  await connection();
  const client = serverClient(await headers(), await getRequestPrincipal());
  const orNull = async <T,>(what: string, read: Promise<T>): Promise<T | null> => {
    try {
      return await read;
    } catch (error) {
      console.error(`[home] the ${what} could not be loaded: ${error instanceof Error ? error.name : 'unknown'}`);
      return null;
    }
  };
  const [line, picks] = await Promise.all([orNull('lineage of the day', client.lineage.home()), orNull('picks of the day', client.home.picks())]);
  return { line, picks };
});

const Latin = ({ children }: { children: string }) => (
  <span lang="und-Latn" translate="no">
    {children}
  </span>
);

/**
 * The whole square of a photo, or the person's monogram on the frame's ground. The square is the part
 * its owner chose to show (ADR 0103), so it is never cut again: in a frame of another shape it
 * stands whole in the middle, and a soft copy of the small picture fills the sides.
 */
function Picture({ name, photo, eager = false, className }: { name: string; photo: PhotoDto | null; eager?: boolean; className: string }) {
  if (!photo) {
    return (
      <span aria-hidden="true" className={cx('grid place-items-center rounded-sm border border-border-subtle bg-surface-2 font-display text-3xl text-fg-muted', className)}>
        {monogram(name)}
      </span>
    );
  }
  return (
    <span className={cx('relative isolate grid place-items-center overflow-hidden rounded-sm bg-surface-2', className)}>
      {/* The app serves the square WebP renditions itself (person-avatar.tsx). */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={photo.small} alt="" width={96} height={96} loading={eager ? 'eager' : 'lazy'} decoding="async" className="absolute inset-0 -z-10 size-full scale-125 object-cover opacity-60 blur-xl" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={photo.large}
        alt=""
        width={512}
        height={512}
        loading={eager ? 'eager' : 'lazy'}
        fetchPriority={eager ? 'high' : undefined}
        decoding="async"
        data-person-photo=""
        className="absolute inset-y-0 left-1/2 aspect-square h-full w-auto max-w-none -translate-x-1/2"
      />
    </span>
  );
}

function GoTo({ href, children, ...rest }: { href: string; children: ReactNode; 'data-testid'?: string }) {
  return (
    <Link href={href} className="link inline-flex min-h-11 items-center gap-1.5 justify-self-start text-ui font-semibold" {...rest}>
      <span>{children}</span>
      <ArrowRightIcon size={16} />
    </Link>
  );
}

/** The way from the earliest teacher down to the person: round faces, each link with its seal. */
function Chain({ person }: { person: HomePersonDto }) {
  const steps = shortPath(person);
  return (
    <div className="grid gap-2.5 border-t border-border-subtle pt-3.5">
      <p className="text-sm text-fg-muted">{chainLabel(person)}</p>
      <ol className="flex flex-wrap items-center" data-testid="home-daily-chain">
        {steps.map((step, i) => (
          <li key={step.kind === 'person' ? step.person.id : 'more'} className={cx('flex items-center', i > 0 && 'grow')}>
            {i > 0 ? (
              <span aria-hidden="true" className="flex min-w-3 flex-1 items-center">
                <span className="h-0.5 min-w-1 flex-1" style={{ background: `var(--${linkStyles[step.link].strokeColor})` }} />
                <Seal kind={linkStyles[step.link].seal} size={14} />
                <span className="h-0.5 min-w-1 flex-1" style={{ background: `var(--${linkStyles[step.link].strokeColor})` }} />
              </span>
            ) : null}
            {step.kind === 'person' ? (
              <Link href={`/people/${step.person.slug}`} className="relative grid size-11 shrink-0 place-items-center rounded-full">
                <PersonAvatar name={step.person.displayName} photo={step.person.photo} size="md" decorative />
                <span className="sr-only" translate="no">
                  {step.person.displayName}
                </span>
              </Link>
            ) : (
              <span className="shrink-0 px-1 text-sm text-fg-muted">
                +{step.count}
                <span className="sr-only"> more people between</span>
              </span>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

function PersonPanel({ person, slot, eager }: { person: HomePersonDto; slot: 'sifu' | 'student'; eager: boolean }) {
  const href = `/people/${person.slug}`;
  const meta = personMeta(person, slot);
  const facts = personFacts(person, slot);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3.5">
      {/* The name below links to the same page: the picture is no second stop for the keyboard. */}
      <Link href={href} tabIndex={-1} aria-hidden="true" className="block">
        <Picture name={person.displayName} photo={person.photo} eager={eager} className="h-62 w-full md:h-80 xl:h-72" />
      </Link>
      <div className="grid gap-1.5">
        <h2 className="font-display text-3xl [overflow-wrap:anywhere]">
          <PersonName name={person.displayName} original={person.original ?? undefined} />
        </h2>
        {meta.length > 0 ? (
          <p className="text-ui text-fg-muted">
            {meta.map((part, i) => (
              <span key={part.text + (part.name ?? '')}>
                {i > 0 ? ' · ' : ''}
                {part.text}
                {part.name ? <Latin>{part.name}</Latin> : null}
              </span>
            ))}
          </p>
        ) : null}
        {facts ? <p className="text-base">{facts}</p> : null}
      </div>
      {person.path.length > 1 ? <Chain person={person} /> : null}
      <GoTo href={href} data-testid={`home-daily-${slot}`}>
        Meet <Latin>{person.displayName}</Latin>
      </GoTo>
    </div>
  );
}

function LineagePanel({ line, lineage }: { line: HomeLineDto; lineage: NonNullable<HomeLineDto['lineage']> }) {
  const root = line.people[0]!;
  const rows = line.people.slice(0, LINE_ROWS);
  const counts = [
    { n: lineage.people, word: countWord(lineage.people, 'person', 'people') },
    { n: lineage.generations, word: countWord(lineage.generations, 'generation', 'generations') },
    ...(lineage.cities > 0 ? [{ n: lineage.cities, word: countWord(lineage.cities, 'city', 'cities') }] : []),
  ];
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4.5">
      <div className="grid gap-1.5">
        <h2 className="font-display text-3xl [overflow-wrap:anywhere]" translate="no">
          {lineage.name}
        </h2>
        <p className="text-base text-fg-muted">
          On the record from <Latin>{root.displayName}</Latin>
          {root.city ? ` in ${root.city}` : ''} down.
        </p>
      </div>
      <dl className="flex gap-4 border-y border-border-subtle py-3.5">
        {counts.map((c) => (
          <div key={c.word} className="flex flex-1 flex-col-reverse">
            <dt className="text-sm text-fg-muted">{c.word}</dt>
            <dd className="font-display text-2xl tabular">{c.n}</dd>
          </div>
        ))}
      </dl>
      <ol className="grid">
        {rows.map((p, i) => {
          const link = i < rows.length - 1 ? relationStatus(line.links[i]!.status, line.links[i]!.certainty) : null;
          return (
            <li key={p.id} className="grid grid-cols-[2.75rem_minmax(0,1fr)] gap-x-4">
              <span className="grid justify-items-center">
                <PersonAvatar name={p.displayName} photo={p.photo} size="md" decorative />
                {link ? (
                  <span className="grid min-h-8 justify-items-center">
                    <span aria-hidden="true" className="w-0.5 [grid-area:1/1]" style={{ background: `var(--${linkStyles[link.kind].strokeColor})` }} />
                    <span className="self-center [grid-area:1/1]">
                      <Seal kind={linkStyles[link.kind].seal} size={16} />
                    </span>
                    <span className="sr-only">Link to the next person: {link.label}</span>
                  </span>
                ) : null}
              </span>
              <span className="grid content-start">
                <Link href={`/people/${p.slug}`} className="inline-flex min-h-11 items-center font-display text-lg text-fg [overflow-wrap:anywhere] hover:underline">
                  <Latin>{p.displayName}</Latin>
                </Link>
                <span className="-mt-1.5 text-sm text-fg-muted">{i === 0 ? 'Founder (as recorded)' : p.startYear ? `Began ${p.startYear}` : p.students > 0 ? 'Teacher' : 'Student'}</span>
              </span>
            </li>
          );
        })}
      </ol>
      <GoTo href={`/explore?focus=${root.id}&lineage=${lineage.id}`} data-testid="home-line-explore">
        Explore <span translate="no">{lineage.name}</span>
      </GoTo>
    </div>
  );
}

/** How the picks are drawn, in the open (ADR 0107). */
function DrawRule() {
  return (
    <details className="border-t border-dashed border-border-strong pt-1 text-sm text-fg-muted" data-testid="home-daily-rule">
      <summary className="inline-flex min-h-11 cursor-pointer items-center underline decoration-border-strong underline-offset-4 hover:text-fg">New picks every day. How they are picked</summary>
      <p className="pb-1.5">
        Everyone with a public profile, a photo and a verified link can be picked. Members on a paid plan have three chances for every one on a
        free plan, and two days a week are kept for free members. On a day without a Sifu to pick, a master from the archive takes the place.
        You can leave the draw in your profile settings.
      </p>
    </details>
  );
}

const PANEL_ROOM = 'min-h-[43rem] md:min-h-[47rem] xl:min-h-[45.5rem]';

export function DailyFallback() {
  return (
    <div className={cx('grid content-start gap-4', PANEL_ROOM)} data-testid="home-daily-loading">
      <p className="eyebrow">Today on the record</p>
      <div className="min-h-11 border-b border-border-subtle" />
      <div className="h-62 rounded-sm bg-surface-2 md:h-80 xl:h-62" />
      <p className="text-ui text-fg-muted">Loading today’s picks…</p>
    </div>
  );
}

export async function HomeDaily() {
  const { line, picks } = await readDaily();
  const tabs: DailyTab[] = [];
  if (line?.lineage && line.people.length > 1)
    tabs.push({ id: 'lineage', label: 'Lineage', heading: 'Lineage of the day', panel: <LineagePanel line={line} lineage={line.lineage} /> });
  if (picks?.sifu) tabs.push({ id: 'sifu', label: 'Sifu', heading: 'Sifu of the day', panel: <PersonPanel person={picks.sifu} slot="sifu" eager /> });
  if (picks?.student) tabs.push({ id: 'student', label: 'Student', heading: 'Student of the day', panel: <PersonPanel person={picks.student} slot="student" eager={!picks.sifu} /> });
  // Nothing on the public record yet: the page shows only what the database holds (ADR 0093).
  if (tabs.length === 0) return null;
  const start = tabs.find((t) => t.id === 'sifu') ?? tabs.at(-1)!;
  const today = new Date();
  return (
    <div className={PANEL_ROOM}>
      <DailyPanel
        tabs={tabs}
        start={start.id}
        date={
          <time dateTime={today.toISOString().slice(0, 10)} data-visual-date="">
            {today.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })}
          </time>
        }
      >
        <DrawRule />
      </DailyPanel>
    </div>
  );
}

/** "Earlier this week": who was picked on the days before, each a way to the profile. */
export async function HomeEarlier() {
  const { picks } = await readDaily();
  if (!picks || picks.earlier.length === 0) return null;
  return (
    <section aria-labelledby="earlier-heading" className="border-t border-border-subtle py-section md:py-section-desktop" data-testid="home-earlier">
      <h2 id="earlier-heading" className="mb-5 font-display text-section">
        Earlier this week
      </h2>
      <ul className="flex gap-3.5 overflow-x-auto scrollbar-none lg:grid lg:grid-cols-5 lg:gap-5 lg:overflow-visible">
        {picks.earlier.map(({ day, slot, person }) => (
          <li key={person.id} className="w-38 shrink-0 lg:w-auto">
            <Link href={`/people/${person.slug}`} className="group grid grid-cols-[minmax(0,1fr)] gap-2 text-fg">
              <Picture name={person.displayName} photo={person.photo} className="aspect-square w-full" />
              <span className="font-display text-lg [overflow-wrap:anywhere] group-hover:underline">
                <Latin>{person.displayName}</Latin>
              </span>
              <span className="text-sm text-fg-muted">
                {slot === 'sifu' ? 'Sifu' : 'Student'} ·{' '}
                <time dateTime={day} data-visual-date="">
                  {new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' })}
                </time>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
