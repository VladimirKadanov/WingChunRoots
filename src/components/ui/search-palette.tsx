'use client';

// The search palette (milestone M07, In scope 4; plan §5.6): Base UI Autocomplete inside a Dialog.
//
// - Opened from the field in the app shell or with Ctrl/⌘+K (src/components/shell/search-trigger.tsx).
//   There is no page-wide "/" key (WCAG 2.1.4).
// - Searches on the server (search.query through the web's oRPC endpoint, POST
//   /api/rpc/search/query; plan §6.8) after a 200 ms pause, aborts a stale request and keeps the
//   previous results on screen while the next ones load. Enter never opens one of those earlier
//   rows: while the search for the query in the field is pending, it runs at once and its first
//   result opens.
// - Never searches during IME composition (compositionstart … compositionend, isComposing): a
//   Chinese name is searched once it is composed. Not on Android, whose keyboards compose every
//   Latin or Cyrillic word (docs/search.md).
// - Groups the results under People, Schools and Lineages. A person shows its display name, the
//   stored name the query matched (person_name; never a generated pinyin or Jyutping key), and the
//   city or lineage that tells namesakes apart.
// - Enter opens the highlighted result; Ctrl/⌘+Enter opens a person in the explorer,
//   /explore?focus=<id>.
// - The last searches stay in this browser only (localStorage, with try/catch) and can be cleared.
//   Every opening reads them again and starts with an empty field.
// - On a phone it fills the screen (dvh, safe areas) and results are chosen by touch (a touch press on
//   a result is never cancelled: WebKit's GTK and WPE ports send no click after one); Back closes it.
//   The sheet and the keyboard hints need room in both directions (SHEET_QUERY): a phone in
//   landscape keeps the full screen.
// - Select mode (M09: choosing a teacher in /dashboard/teachers/new): people only, no pages and no
//   recent searches (the history is for finding pages again); Enter or a tap hands the person to
//   `onSelect` and closes the palette, without navigating and without remembering the query.

import { Autocomplete } from '@base-ui/react/autocomplete';
import { Dialog } from '@base-ui/react/dialog';
import { useRouter } from 'next/navigation';
import { type KeyboardEvent, useEffect, useEffectEvent, useId, useRef, useState } from 'react';

import { ArrowRightIcon, CloseIcon, SearchIcon } from '@/components/icons';
import { Seal } from '@/components/ink/seal';
import { PersonAvatar } from '@/components/lineage/person-avatar';
import { cx } from '@/lib/cx';
import { RECENT_SEARCHES_MAX, readRecentSearches, writeRecentSearches } from '@/lib/recent-searches';
import { countryName } from '@/lib/regions';
import { keepTypedName } from '@/lib/typed-name';
import { afterPaint } from './use-after-paint';
import { releaseLayerEntry, useBackToClose } from './use-back-to-close';
import { useMediaQuery } from './use-media-query';

/** The search answer (src/server/dto/search.ts), as the browser receives it. */
interface SearchName {
  value: string;
  lang: string;
  script: string;
}
interface SearchAnswer {
  query: string;
  /** More people match than the list holds (LIMITS.people, src/server/search/query.ts). */
  morePeople: boolean;
  people: {
    id: string;
    slug: string;
    displayName: SearchName;
    matched: SearchName | null;
    city: string | null;
    countryCode: string | null;
    lineageName: string | null;
    verified: boolean;
    /** ADR 0056: an unclaimed living record (not on WingChunRoots yet). Optional: an older cached answer lacks it. */
    invitable?: boolean;
    /** Journey review P2-9 (ADR 0085). Optional: an older cached answer lacks them. */
    record?: 'claimed' | 'unclaimed' | 'historical';
    verifiedInstructor?: boolean;
    /** M14: the profile photo (a public person only; null without one). */
    photo?: { small: string; large: string } | null;
    /** ADR 0047: the latest public rank and a public school of a featured profile; null otherwise. */
    rank?: string | null;
    school?: { slug: string; name: string } | null;
  }[];
  schools: { id: string; slug: string; name: string; city: string; countryCode: string; instructor: { slug: string; displayName: SearchName } | null }[];
  /** ADR 0051: approved organizations. Optional: an answer cached before it had them still reads. */
  organizations?: { id: string; slug: string; name: string; kindLabel: string; countryCode: string | null }[];
  lineages: { id: string; slug: string; name: string; root: { slug: string; displayName: SearchName } }[];
  /** Role replay 2026-11-25 (P2-5). Optional: an answer cached before they existed still reads. */
  events?: { id: string; slug: string; title: string; startsAt: string; timezone: string; city: string | null; countryCode: string | null; online: boolean }[];
  place?: { id: string; name: string; countryCode: string; schools: number; events: number } | null;
  first?: 'schools' | 'events' | 'organizations' | 'lineages' | null;
}

/** A person result, as select mode hands it over (M09). */
export type PersonHit = SearchAnswer['people'][number];

const RECORD_LABELS = { claimed: 'Claimed profile', unclaimed: 'Unclaimed record', historical: 'Historical record' } as const;
/** A school result, as select mode for schools hands it over (role replay 2026-11-25, P2-4). */
export type SchoolHit = SearchAnswer['schools'][number];

type Item =
  | { kind: 'person'; key: string; label: string; href: string; explore: string; hit: PersonHit }
  | { kind: 'school'; key: string; label: string; href: string; hit: SearchAnswer['schools'][number] }
  | { kind: 'organization'; key: string; label: string; href: string; hit: NonNullable<SearchAnswer['organizations']>[number] }
  | { kind: 'lineage'; key: string; label: string; href: string; hit: SearchAnswer['lineages'][number] }
  | { kind: 'event'; key: string; label: string; href: string; hit: NonNullable<SearchAnswer['events']>[number] }
  | { kind: 'place'; key: string; label: string; href: string; note: string }
  | { kind: 'page'; key: string; label: string; href: string }
  | { kind: 'recent'; key: string; label: string };

interface Group {
  value: string;
  items: Item[];
}

/** The pause after the last keystroke before the search runs (plan §5.6). */
export const SEARCH_DEBOUNCE_MS = 200;
/**
 * The sheet and the keyboard hints, the same as the `sheet:` variant of src/app/globals.css: from
 * 640 px wide and 512 px high. Narrower, or lower (a phone in landscape), the palette fills the screen.
 */
const SHEET_QUERY = '(min-width: 40rem) and (min-height: 32rem)';
/**
 * Android keyboards (Gboard, Samsung) send every Latin or Cyrillic word as a composition, so the
 * composition gate would stop search-as-you-type there; Base UI drops its own composition
 * tracking on Android for the same reason (mui/base-ui#2942). The cost, an Android Chinese input
 * method's Latin letters being searched too, is in docs/search.md.
 */
const ANDROID = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
/** The empty palette's links (phone review 2026-11, ADR 0053). */
/** Journey review P3-14: the next steps when no public record matches. */
const NOT_FOUND_LINKS = [
  { href: '/dashboard/teachers/new', label: 'Not on the record? Add and invite your teacher' },
  { href: '/onboarding', label: 'Is this you? Set up your profile' },
] as const;

const QUICK_LINKS: readonly { label: string; href: string }[] = [
  { label: 'Find a school near you', href: '/schools' },
  { label: 'Upcoming events', href: '/events' },
  { label: 'Explore a lineage', href: '/explore' },
];

/** Pages of the app the palette offers by their title (plan §5.6: the Pages group). */
const PAGES: readonly { label: string; href: string }[] = [
  { label: 'Home', href: '/' },
  { label: 'Plans', href: '/plans' },
  // ADR 0051: the list of organizations.
  { label: 'Organizations', href: '/organizations' },
  // ADR 0100: the public library of books and articles.
  { label: 'Library', href: '/library' },
  { label: 'Your dashboard', href: '/dashboard' },
  // M09: teacher requests.
  { label: 'Your teachers', href: '/dashboard/teachers' },
  { label: 'Name a teacher', href: '/dashboard/teachers/new' },
  { label: 'Student requests', href: '/dashboard/students/requests' },
  { label: 'Your profile', href: '/dashboard/profile' },
  // Usability review 2026-11: the account settings are one area under /account.
  { label: 'Settings', href: '/account' },
  { label: 'Sign-in and security', href: '/account/security' },
  { label: 'Plan and billing', href: '/account/plan' },
  { label: 'Notification settings', href: '/account/notifications' },
  { label: 'Privacy', href: '/account/privacy' },
  { label: 'Terms of use', href: '/legal/terms' },
  { label: 'Privacy notice', href: '/legal/privacy' },
  // Phone review 2026-11 (ADR 0053): Licenses stays reachable from the legal line, not from search.
  { label: 'Sign in', href: '/sign-in' },
  { label: 'Create an account', href: '/sign-up' },
];

/** The pages whose title has a word starting with the query (two letters or more). */
function pagesFor(query: string): Item[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  return PAGES.filter((page) => page.label.toLowerCase().split(/\s+/).some((word) => word.startsWith(q)) || page.label.toLowerCase().startsWith(q)).map(
    (page) => ({ kind: 'page' as const, key: `page:${page.href}`, label: page.label, href: page.href }),
  );
}


const isChinese = (lang: string) => (lang === 'zh' || lang.startsWith('zh-') || lang.startsWith('yue-Han')) && !lang.includes('Latn');

function Name({ name, className }: { name: SearchName; className?: string }) {
  return (
    <span lang={name.lang} translate="no" className={cx(isChinese(name.lang) && 'cjk', className)}>
      {name.value}
    </span>
  );
}

type SelectKind = 'person' | 'school' | null;

function groupsOf(answer: SearchAnswer | null, query: string, selecting: SelectKind = null): Group[] {
  const select = selecting !== null;
  const pages = select ? [] : pagesFor(query);
  if (!answer) return pages.length > 0 ? [{ value: 'Pages', items: pages }] : [];
  const byKey: Partial<Record<'people' | 'schools' | 'events' | 'organizations' | 'lineages', Group>> = {};
  if (selecting !== 'school' && answer.people.length > 0) {
    byKey.people = {
      value: 'People',
      items: answer.people.map((hit) => ({
        kind: 'person' as const,
        key: `person:${hit.id}`,
        label: hit.displayName.value,
        href: `/people/${hit.slug}`,
        explore: `/explore?focus=${hit.id}`,
        hit,
      })),
    };
  }
  // Role replay 2026-11-25 (P2-5): every school opens its own page (they exist since M11).
  if ((selecting === 'school' || !select) && answer.schools.length > 0) {
    byKey.schools = {
      value: 'Schools',
      items: answer.schools.map((hit) => ({ kind: 'school' as const, key: `school:${hit.id}`, label: hit.name, href: `/schools/${hit.slug}`, hit })),
    };
  }
  if (!select && answer.events && answer.events.length > 0) {
    byKey.events = {
      value: 'Events',
      items: answer.events.map((hit) => ({ kind: 'event' as const, key: `event:${hit.id}`, label: hit.title, href: `/events/${hit.slug}`, hit })),
    };
  }
  if (!select && answer.organizations && answer.organizations.length > 0) {
    byKey.organizations = {
      value: 'Organizations',
      items: answer.organizations.map((hit) => ({ kind: 'organization' as const, key: `organization:${hit.id}`, label: hit.name, href: `/organizations/${hit.slug}`, hit })),
    };
  }
  if (!select && answer.lineages.length > 0) {
    byKey.lineages = {
      value: 'Lineages',
      items: answer.lineages.map((hit) => ({ kind: 'lineage' as const, key: `lineage:${hit.id}`, label: hit.name, href: `/people/${hit.root.slug}/lineage`, hit })),
    };
  }
  const groups: Group[] = [];
  // The city the query names comes first: its schools and its events, each with how many.
  const place = !select ? answer.place : null;
  if (place) {
    const items: Item[] = [];
    if (place.schools > 0) {
      items.push({ kind: 'place', key: `place-schools:${place.id}`, label: `Schools in ${place.name}`, href: `/schools?${new URLSearchParams({ near: place.name })}`, note: String(place.schools) });
    }
    if (place.events > 0) {
      items.push({ kind: 'place', key: `place-events:${place.id}`, label: `Events in ${place.name}`, href: `/events?${new URLSearchParams({ place: place.id })}`, note: String(place.events) });
    }
    if (items.length > 0) groups.push({ value: place.name, items });
  }
  // A multi-word query that names a school, an event, an organization or a lineage exactly puts it before People.
  const order = ['people', 'schools', 'events', 'organizations', 'lineages'] as const;
  const first = answer.first ?? null;
  for (const key of first ? [first, ...order.filter((k) => k !== first)] : order) {
    const group = byKey[key];
    if (group) groups.push(group);
  }
  if (pages.length > 0) groups.push({ value: 'Pages', items: pages });
  return groups.filter((g) => g.items.length > 0);
}

/** The day an event starts, in its own zone ("13 Mar 2027"). */
function eventDay(startsAt: string, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: timezone }).format(new Date(startsAt));
  } catch {
    return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(startsAt));
  }
}

function ItemBody({ item, select = false }: { item: Item; select?: boolean }) {
  if (item.kind === 'recent') {
    return (
      <span className="flex min-w-0 items-center gap-3">
        <SearchIcon size={16} className="shrink-0 text-fg-subtle" />
        <span className="min-w-0 truncate" translate="no">
          {item.label}
        </span>
      </span>
    );
  }
  if (item.kind === 'page') {
    return (
      <span className="grid min-w-0 gap-0.5">
        <span className="text-ui font-semibold">{item.label}</span>
        <span className="text-sm text-fg-subtle" translate="no">
          {item.href}
        </span>
      </span>
    );
  }
  if (item.kind === 'person') {
    const { hit } = item;
    const where = [hit.city, countryName(hit.countryCode), hit.lineageName].filter(Boolean).join(' · ');
    // M14: the photo or the monogram before the result, decorative: the option is already named by
    // the person's name beside it.
    return (
      <span className="flex min-w-0 items-start gap-3">
        <PersonAvatar name={hit.displayName.value} photo={hit.photo} size="sm" decorative className="mt-0.5" />
        <span className="grid min-w-0 gap-0.5">
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <Name name={hit.displayName} className="font-display text-lg leading-snug [overflow-wrap:anywhere]" />
            {hit.matched ? <Name name={hit.matched} className="text-ui text-fg-muted [overflow-wrap:anywhere]" /> : null}
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-sm text-fg-subtle">
            {/* Journey review P2-9 (ADR 0085): "Verified" is for links; a person's line says what
                kind of record they are, and "Verified instructor" where the reviewers checked it. */}
            {hit.record ? (
              <span className="font-semibold text-fg-muted" data-testid="search-person-record" data-record={hit.record}>
                {RECORD_LABELS[hit.record]}
              </span>
            ) : null}
            {hit.verifiedInstructor ? (
              <span className="inline-flex items-center gap-1 font-semibold text-fg-muted" data-testid="search-person-instructor">
                <Seal kind="check" size={14} />
                Verified instructor
              </span>
            ) : null}
            {where ? <span className="[overflow-wrap:anywhere]">{where}</span> : null}
          </span>
          {/* ADR 0056: choosing a teacher, a record nobody has claimed is said in words before it is chosen. */}
          {select && hit.invitable ? (
            <span className="text-sm text-fg-muted" data-testid="search-person-not-joined">
              Not on WingChunRoots yet
            </span>
          ) : null}
          {/* ADR 0047: the rank and school of a featured profile, in words. */}
          {hit.rank || hit.school ? (
            <span className="text-sm text-fg-muted [overflow-wrap:anywhere]" data-testid="search-person-card">
              {[hit.rank, hit.school ? `at ${hit.school.name}` : null].filter(Boolean).join(' · ')}
            </span>
          ) : null}
        </span>
      </span>
    );
  }
  if (item.kind === 'school') {
    const { hit } = item;
    return (
      <span className="grid min-w-0 gap-0.5">
        <span className="font-display text-lg leading-snug [overflow-wrap:anywhere]">{hit.name}</span>
        <span className="text-sm text-fg-subtle [overflow-wrap:anywhere]">
          {[hit.city, countryName(hit.countryCode)].filter(Boolean).join(', ')}
          {hit.instructor ? (
            <>
              {' · taught by '}
              <Name name={hit.instructor.displayName} />
            </>
          ) : null}
        </span>
      </span>
    );
  }
  if (item.kind === 'place') {
    return (
      <span className="flex min-w-0 items-center justify-between gap-3">
        <span className="text-ui font-semibold [overflow-wrap:anywhere]">{item.label}</span>
        <span className="shrink-0 text-sm text-fg-muted">({item.note})</span>
      </span>
    );
  }
  if (item.kind === 'event') {
    const { hit } = item;
    return (
      <span className="grid min-w-0 gap-0.5">
        <span className="font-display text-lg leading-snug [overflow-wrap:anywhere]">{hit.title}</span>
        <span className="text-sm text-fg-subtle [overflow-wrap:anywhere]">
          {[eventDay(hit.startsAt, hit.timezone), hit.online ? 'Online' : [hit.city, countryName(hit.countryCode)].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}
        </span>
      </span>
    );
  }
  if (item.kind === 'organization') {
    const { hit } = item;
    return (
      <span className="grid min-w-0 gap-0.5">
        <span className="font-display text-lg leading-snug [overflow-wrap:anywhere]">{hit.name}</span>
        <span className="text-sm text-fg-subtle">{[hit.kindLabel, countryName(hit.countryCode)].filter(Boolean).join(' · ')}</span>
      </span>
    );
  }
  const { hit } = item;
  return (
    <span className="grid min-w-0 gap-0.5">
      <span className="font-display text-lg leading-snug [overflow-wrap:anywhere]">{hit.name}</span>
      <span className="text-sm text-fg-subtle">
        Founded with <Name name={hit.root.displayName} />
      </span>
    </span>
  );
}

export interface SearchPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** M09: select mode. People only; choosing one calls this instead of opening its profile. */
  onSelect?: (person: PersonHit) => void;
  /** Role replay 2026-11-25 (P2-4): select mode for schools. Schools only; choosing one calls this. */
  onSelectSchool?: (school: SchoolHit) => void;
  /** The dialog's name and the field's label in select mode. */
  selectLabel?: string;
  /** What select mode says before anything is typed (the default speaks of a teacher). */
  selectHint?: string;
  /** Select mode: where someone who is not found is added; the typed name goes along in this page's memory, never in the address. */
  addHref?: string;
  /** Text the palette opens with, searched at once (the home page's search). Empty: an empty field. */
  initialQuery?: string;
  /**
   * Keeps the dialog's elements once it has closed, hidden and emptied, so that the next opening
   * shows them instead of building them anew (the app shell's palette: plan §5.8 (c), INP).
   */
  keepMounted?: boolean;
}

/**
 * The palette. Mounted open (its first use: the shell loads it on first opening, src/components/
 * shell/search-trigger.tsx), it is built once the frame that answers the tap or the key has been
 * painted (plan §5.8 (c), INP): building the Dialog and the Autocomplete, their focus move and the
 * page's scroll lock held that frame back. Mounted closed, it is built at once.
 */
export default function SearchPalette(props: SearchPaletteProps) {
  const [built, setBuilt] = useState(!props.open);
  useEffect(() => {
    if (!built) return afterPaint(() => setBuilt(true));
  }, [built]);
  return built ? <Palette {...props} /> : null;
}

function Palette({ open, onOpenChange, onSelect, onSelectSchool, selectLabel = 'Choose a person', selectHint, addHref, initialQuery = '', keepMounted = false }: SearchPaletteProps) {
  const selecting: SelectKind = onSelectSchool !== undefined ? 'school' : onSelect !== undefined ? 'person' : null;
  const select = selecting !== null;
  const router = useRouter();
  const [query, setQuery] = useState(initialQuery);
  // Keys typed before the field had the focus arrive as a longer text (SearchHost): the field takes it.
  const [given, setGiven] = useState(initialQuery);
  if (initialQuery !== given) {
    setGiven(initialQuery);
    if (open) setQuery(initialQuery);
  }
  const [answer, setAnswer] = useState<SearchAnswer | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  // The palette loads only in the browser, on first use: the history can be read at once. Select
  // mode shows no history (it is for finding pages again).
  const [recent, setRecent] = useState<string[]>(() => (select ? [] : readRecentSearches()));
  // Every opening starts afresh: an empty field (or the text it was opened with), and the history
  // as storage has it now (cleared on sign-out, or by another tab), never the last query and
  // results kept in memory.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQuery(initialQuery);
      setAnswer(null);
      setFailed(false);
      setRecent(select ? [] : readRecentSearches());
    }
  }
  // Kept mounted: the dialog is on screen from its opening until its closing has ended, and only
  // then is it the page's search palette (data-testid). Once closed, its query, results and history
  // are dropped, so its hidden elements hold nothing of the last search, as an unmounted dialog.
  const [onScreen, setOnScreen] = useState(open);
  if (open && !onScreen) setOnScreen(true);
  const closed = () => {
    setOnScreen(false);
    setQuery('');
    setAnswer(null);
    setFailed(false);
    setRecent([]);
  };
  const composing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const controller = useRef<AbortController | null>(null);
  const highlighted = useRef<Item | undefined>(undefined);
  // The trimmed query whose answer is on screen, and an Enter that waits for the next answer.
  const shownFor = useRef('');
  const opening = useRef<{ explore: boolean } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const hintId = useId();
  // The keyboard hints are shown (and describe the dialog) with the sheet; a phone has no such keys.
  const wide = useMediaQuery(SHEET_QUERY);
  const cancelPending = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    opening.current = null;
  };
  // Every way of closing comes here: a pending search is cancelled and its spinner cleared.
  const close = () => {
    cancelPending();
    shownFor.current = '';
    controller.current?.abort();
    setLoading(false);
    onOpenChange(false);
  };
  useBackToClose(open, close);

  // Nothing outlives the palette: a pending search is cancelled when it unmounts.
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      controller.current?.abort();
    },
    [],
  );

  const run = async (q: string): Promise<SearchAnswer | null> => {
    // A search that runs now replaces any that waits for its pause.
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    controller.current?.abort();
    const trimmed = q.trim();
    if (!trimmed) {
      setAnswer(null);
      shownFor.current = '';
      setLoading(false);
      setFailed(false);
      return null;
    }
    const mine = new AbortController();
    controller.current = mine;
    setLoading(true);
    try {
      // The web's oRPC endpoint (plan §6.8; /api/v1 is the contract of the future mobile app), in
      // its wire format ({ json: input } → { json: output }). POST: the query (a name) never
      // travels in a URL (plan §6.4).
      const response = await fetch('/api/rpc/search/query', {
        method: 'POST',
        signal: mine.signal,
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ json: { q: trimmed } }),
      });
      if (!response.ok) throw new Error(`search ${response.status}`);
      const next = ((await response.json()) as { json: SearchAnswer }).json;
      if (mine.signal.aborted) return null;
      setAnswer(next);
      shownFor.current = trimmed;
      setFailed(false);
      return next;
    } catch {
      if (mine.signal.aborted) return null;
      setFailed(true);
      return null;
    } finally {
      if (!mine.signal.aborted) setLoading(false);
    }
  };

  const schedule = (q: string) => {
    // Typing again also drops an Enter that waited for the answer to the shorter query.
    cancelPending();
    // While an input method composes a name, nothing is sent (plan §5.6); compositionend searches.
    if (composing.current) return;
    timer.current = setTimeout(() => void run(q), SEARCH_DEBOUNCE_MS);
  };

  // Opened with a text: it is searched as if it had been typed.
  const searchInitial = useEffectEvent(() => {
    if (initialQuery.trim()) schedule(initialQuery);
  });
  useEffect(() => {
    if (open) searchInitial();
  }, [open, initialQuery]);

  const remember = (q: string) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    const next = [trimmed, ...readRecentSearches().filter((r) => r !== trimmed)].slice(0, RECENT_SEARCHES_MAX);
    writeRecentSearches(next);
    setRecent(next);
  };

  const go = (href: string) => {
    remember(query);
    // The result takes the palette's history entry: Back from it returns to the page below.
    releaseLayerEntry();
    close();
    router.replace(href);
  };

  const choose = (item: Item, explore = false) => {
    if (select) {
      // Select mode: the person goes to the form; the palette closes where it was opened.
      if (item.kind === 'school' && onSelectSchool) {
        close();
        onSelectSchool(item.hit);
      } else if (item.kind === 'person' && onSelect) {
        close();
        onSelect(item.hit);
      }
      return;
    }
    if (item.kind === 'recent') {
      setQuery(item.label);
      void run(item.label);
      return;
    }
    go(explore && item.kind === 'person' ? item.explore : item.href);
  };

  const trimmed = query.trim();
  const groups: Group[] = trimmed
    ? groupsOf(answer, trimmed, selecting)
    : recent.length > 0
      ? [{ value: 'Recent searches', items: recent.map((r) => ({ kind: 'recent' as const, key: `recent:${r}`, label: r })) }]
      : [];
  const count = groups.reduce((n, g) => n + g.items.length, 0);
  const shown = `${count} ${count === 1 ? 'result' : 'results'}${loading ? ', updating…' : ''}`;
  const status = !trimmed
    ? ''
    : failed
      ? 'Search is not available right now.'
      : loading && !answer
        ? 'Searching…'
        : answer && count === 0
          ? `No public record matches “${trimmed}”.`
          : answer?.morePeople
            ? // The people list is cut at LIMITS.people: the count is not the whole number of matches.
              `${shown}. Only the first ${answer.people.length} people are shown: type more of the name to narrow the list.`
            : answer
              ? shown
              : '';

  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || composing.current || event.key !== 'Enter') return;
    const explore = event.ctrlKey || event.metaKey;
    // Enter while the rows on screen still answer an earlier query (its pause or its request is
    // pending, or it failed): none of them opens. The search runs now and its first result opens,
    // unless the person types on or closes the palette first.
    if (trimmed && (timer.current !== null || loading || shownFor.current !== trimmed)) {
      event.preventDefault();
      event.stopPropagation();
      const wait = { explore };
      opening.current = wait;
      void run(query).then((fresh) => {
        if (!fresh || opening.current !== wait) return;
        opening.current = null;
        const first = groupsOf(fresh, trimmed, selecting)[0]?.items[0];
        if (first) choose(first, explore);
      });
      return;
    }
    // Ctrl/⌘+Enter: the highlighted person in the explorer (plan §5.6), before Autocomplete's own Enter.
    if (explore && !select) {
      const item = highlighted.current;
      if (item && item.kind !== 'recent') {
        event.preventDefault();
        event.stopPropagation();
        choose(item, true);
      }
    }
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      onOpenChangeComplete={(now) => {
        if (!now && keepMounted) closed();
      }}
    >
      <Dialog.Portal keepMounted={keepMounted}>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-scrim transition-opacity duration-(--duration-base) ease-out data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Viewport className="fixed inset-0 z-50 flex items-stretch justify-center sheet:items-start sheet:px-4 sheet:pt-[max(4rem,env(safe-area-inset-top,0px))] sheet:pb-4">
          <Dialog.Popup
            data-testid={onScreen || !keepMounted ? 'search-palette' : undefined}
            aria-describedby={wide ? hintId : undefined}
            className={cx(
              'relative flex w-full flex-col bg-surface-2 text-fg outline-none [--seal-ground:var(--surface-2)]',
              // A phone: the whole screen (dvh), clear of the notch and the home indicator.
              'h-dvh pt-[env(safe-area-inset-top,0px)] pr-[env(safe-area-inset-right,0px)] pb-[env(safe-area-inset-bottom,0px)] pl-[env(safe-area-inset-left,0px)]',
              // From 640 × 512 px (SHEET_QUERY): a sheet of paper under the top edge.
              'sheet:h-auto sheet:max-h-[min(40rem,calc(100dvh-6rem))] sheet:max-w-[40rem] sheet:rounded-lg sheet:border sheet:border-border-subtle sheet:p-0 sheet:shadow-pop',
              'transition-[opacity,transform] duration-(--duration-base) ease-out data-ending-style:opacity-0 data-starting-style:opacity-0 sheet:data-ending-style:-translate-y-2 sheet:data-starting-style:-translate-y-2',
            )}
          >
            <Dialog.Title className="sr-only">{select ? selectLabel : 'Search'}</Dialog.Title>
            <Autocomplete.Root
              open
              inline
              items={groups}
              filter={null}
              value={query}
              onValueChange={(value, details) => {
                // Choosing an item writes its label into the field; only typing searches.
                if (details.reason === 'item-press') return;
                // Esc closes the palette (its own Dialog), rather than only emptying the field.
                if (details.reason === 'escape-key') {
                  close();
                  return;
                }
                setQuery(value);
                schedule(value);
              }}
              itemToStringValue={(item: Item) => item.label}
              autoHighlight
              onItemHighlighted={(item) => {
                highlighted.current = item as Item | undefined;
              }}
            >
              <div
                onKeyDownCapture={onKeyDownCapture}
                // The input draws no outline of its own: the row's gold rule marks the focus (WCAG 2.4.7).
                className="flex items-center gap-1 border-b-2 border-border-subtle pr-1 pl-4 has-[input:focus-visible]:border-focus sheet:pr-2"
              >
                <SearchIcon size={20} className="shrink-0 text-fg-subtle" />
                <Autocomplete.Input
                  ref={input}
                  aria-label={select ? selectLabel : 'Search people, schools, events and lineages'}
                  placeholder="Any name, any script"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  enterKeyHint="search"
                  onCompositionStart={() => {
                    if (ANDROID) return;
                    composing.current = true;
                    cancelPending();
                  }}
                  onCompositionEnd={(event) => {
                    if (ANDROID) return;
                    composing.current = false;
                    const value = event.currentTarget.value;
                    setQuery(value);
                    schedule(value);
                  }}
                  className="min-h-14 min-w-0 flex-1 bg-transparent px-2 text-field text-fg outline-none placeholder:text-fg-subtle"
                />
                {loading ? (
                  <span aria-hidden="true" className="mr-1 size-4 shrink-0 animate-spin rounded-full border-2 border-fg-subtle border-r-transparent motion-reduce:animate-none" />
                ) : null}
                <Dialog.Close
                  aria-label="Close search"
                  className="inline-grid size-11 shrink-0 place-items-center rounded-sm text-fg-muted hover:bg-surface-3 hover:text-fg active:bg-surface-pressed"
                >
                  <CloseIcon size={20} />
                </Dialog.Close>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain sheet:flex-initial">
                <Autocomplete.Status className="block px-4 pt-3 text-sm text-fg-muted empty:hidden">{status}</Autocomplete.Status>
                {failed && trimmed ? (
                  <p className="px-4 pt-1">
                    <button type="button" onClick={() => void run(query)} className="link inline-flex min-h-11 items-center text-sm font-semibold">
                      Try again
                    </button>
                  </p>
                ) : null}
                {trimmed && answer && count === 0 && !loading && !failed ? (
                  <p className="px-4 pt-1 pb-4 text-sm text-fg-muted">
                    Only public profiles are searched. Names are spelled many ways: try the Chinese characters, Jyutping, pinyin, the Hong
                    Kong spelling or Cyrillic.
                  </p>
                ) : null}
                {/* Journey review P3-14: nothing found is a way on too (the pages ask a visitor to sign in first). */}
                {trimmed && answer && count === 0 && !loading && !failed && !select ? (
                  <nav aria-label="Next steps" className="grid px-2 pb-3" data-testid="palette-not-found-links">
                    {NOT_FOUND_LINKS.map((link) => (
                      <a
                        key={link.href}
                        href={link.href}
                        onClick={(event) => {
                          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                          event.preventDefault();
                          go(link.href);
                        }}
                        className="flex min-h-11 items-center justify-between gap-3 rounded-sm px-2 text-ui hover:bg-surface-3"
                      >
                        {link.label}
                        <ArrowRightIcon size={16} className="text-fg-muted" />
                      </a>
                    ))}
                  </nav>
                ) : null}
                {/* Staging test 2026-12-29: not found while choosing a teacher was a dead end; the way on was under the search. */}
                {trimmed && answer && !loading && !failed && addHref ? (
                  <p className="px-2 pb-3">
                    <a
                      href={addHref}
                      data-testid="palette-add-person"
                      onClick={(event) => {
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                        event.preventDefault();
                        keepTypedName(trimmed);
                        releaseLayerEntry();
                        close();
                        router.replace(addHref);
                      }}
                      className="flex min-h-11 items-center justify-between gap-3 rounded-sm px-2 text-ui font-semibold hover:bg-surface-3"
                    >
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        {count === 0 ? 'Add' : 'Not in this list? Add'} “{trimmed}”
                      </span>
                      <ArrowRightIcon size={16} className="shrink-0 text-fg-muted" />
                    </a>
                  </p>
                ) : null}
                {!trimmed && recent.length === 0 && select ? (
                  <p className="px-4 py-4 text-sm text-fg-muted">
                    {selectHint ??
                      "Type your teacher's name in any spelling. Only public profiles are found; a teacher appears here once their profile is public."}
                  </p>
                ) : null}
                {!trimmed && recent.length === 0 && !select ? (
                  <p className="px-4 py-4 text-sm text-fg-muted">
                    Search by any spelling: <span translate="no">So Ching Laam</span>,{' '}
                    <span lang="zh-Hant" translate="no" className="cjk">
                      蘇晴嵐
                    </span>
                    , <span translate="no">sou cing laam</span> or <span translate="no">Su Qinglan</span> find the same person.
                  </p>
                ) : null}
                {/* Phone review 2026-11 (ADR 0053): before anything is typed, the places most people
                    come for, so the empty palette is a way somewhere too. Links, out of the listbox. */}
                {!trimmed && !select ? (
                  <nav aria-label="Go to" className="grid px-2 pb-2" data-testid="palette-quick-links">
                    {QUICK_LINKS.map((link) => (
                      <a
                        key={link.href}
                        href={link.href}
                        onClick={(event) => {
                          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                          event.preventDefault();
                          go(link.href);
                        }}
                        className="flex min-h-11 items-center justify-between gap-3 rounded-sm px-2 text-ui hover:bg-surface-3"
                      >
                        {link.label}
                        <ArrowRightIcon size={16} className="text-fg-muted" />
                      </a>
                    ))}
                  </nav>
                ) : null}
                {!trimmed && recent.length > 0 ? (
                  // Clear sits outside the listbox: a button is no option, and it is no part of the group's name.
                  <p className="flex flex-wrap items-center justify-between gap-x-3 px-4 pt-2 text-sm text-fg-muted">
                    <span>Your last searches stay only in this browser and are cleared when you sign out.</span>
                    <button
                      type="button"
                      onClick={() => {
                        writeRecentSearches([]);
                        setRecent([]);
                        // The button goes with the list: the focus returns to the field.
                        input.current?.focus();
                      }}
                      className="link inline-flex min-h-11 min-w-11 items-center text-ui font-semibold"
                    >
                      Clear<span className="sr-only"> recent searches</span>
                    </button>
                  </p>
                ) : null}
                <Autocomplete.List className="pb-2">
                  {(group: Group) => (
                    <Autocomplete.Group key={group.value} items={group.items} className="pt-2">
                      <Autocomplete.GroupLabel className="flex min-h-9 items-center px-4 eyebrow">{group.value}</Autocomplete.GroupLabel>
                      <Autocomplete.Collection>
                        {(item: Item) => (
                          <Autocomplete.Item
                            key={item.key}
                            value={item}
                            // Base UI cancels the pointerdown on a result so that the field keeps the focus. For a touch,
                            // WebKit's GTK and WPE ports then count the whole tap as handled and send no click, so the
                            // result never opened there (the iPhone WebKit of CI). A touch keeps its pointerdown; the field
                            // keeps the focus all the same, as Base UI also cancels the mousedown that follows a tap.
                            onPointerDownCapture={(event) => {
                              if (event.pointerType === 'touch') event.preventBaseUIHandler();
                            }}
                            onClick={() => choose(item)}
                            data-kind={item.kind}
                            // The highlighted result is the keyboard's place (aria-activedescendant): a gold bar and frame
                            // as well as the tint, at least 3:1 in both themes (WCAG 1.4.11).
                            className="group mx-2 grid min-h-14 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-sm px-3 py-2 outline-none select-none data-highlighted:bg-surface-3 data-highlighted:shadow-[inset_3px_0_0_var(--focus),inset_0_0_0_1px_var(--focus)] active:bg-surface-pressed"
                          >
                            <ItemBody item={item} select={select} />
                            <ArrowRightIcon size={16} className="invisible text-fg-muted group-data-highlighted:visible" />
                          </Autocomplete.Item>
                        )}
                      </Autocomplete.Collection>
                    </Autocomplete.Group>
                  )}
                </Autocomplete.List>
              </div>

              <p id={hintId} className="hidden flex-wrap gap-x-4 gap-y-1 border-t border-border-subtle px-4 py-2.5 text-xs text-fg-muted sheet:flex">
                <span>
                  <kbd className="font-sans font-semibold">↑</kbd> <kbd className="font-sans font-semibold">↓</kbd> to move
                </span>
                <span>
                  <kbd className="font-sans font-semibold">Enter</kbd> {select ? 'to choose' : 'to open'}
                </span>
                {select ? null : (
                  <span>
                    <kbd className="font-sans font-semibold">Ctrl</kbd>/<kbd className="font-sans font-semibold">⌘</kbd>+
                    <kbd className="font-sans font-semibold">Enter</kbd> to open a person in the explorer
                  </span>
                )}
                <span>
                  <kbd className="font-sans font-semibold">Esc</kbd> to close
                </span>
              </p>
            </Autocomplete.Root>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
