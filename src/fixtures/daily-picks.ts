// The demo picks of the home page (docs/adr/0107-home-daily-picks.md): the same demo people on every
// seed, dated from the day of the seed back, so the page looks the same in every test run. They are
// demo records with a demo photo; today's two are members the worker's draw would keep.

export interface DemoDailyPick {
  /** YYYY-MM-DD (UTC). */
  day: string;
  slot: 'lineage' | 'sifu' | 'student';
  /** The person's or the lineage's demo slug. */
  slug: string;
}

const PICKS: readonly { back: number; slot: DemoDailyPick['slot']; slug: string }[] = [
  { back: 0, slot: 'lineage', slug: 'demo-lineage-a' },
  { back: 0, slot: 'sifu', slug: 'demo-pro-sifu-8' },
  { back: 0, slot: 'student', slug: 'demo-two-lineages' },
  { back: 1, slot: 'lineage', slug: 'demo-lineage-b' },
  { back: 1, slot: 'sifu', slug: 'demo-cjk-name' },
  { back: 1, slot: 'student', slug: 'demo-converging' },
  { back: 2, slot: 'lineage', slug: 'demo-lineage-c' },
  { back: 2, slot: 'sifu', slug: 'demo-hub-b' },
  { back: 3, slot: 'sifu', slug: 'demo-root-b' },
];

/** The picks around `day` (the start of a UTC day). */
export function demoDailyPicks(day: Date): DemoDailyPick[] {
  return PICKS.map(({ back, slot, slug }) => ({ day: new Date(day.getTime() - back * 86_400_000).toISOString().slice(0, 10), slot, slug }));
}
