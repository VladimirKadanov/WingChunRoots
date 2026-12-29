// The draw of the Sifu and student of the day (ADR 0107): the odds the page states, the days kept
// for free members and the rest after a pick. Pure: no database.

import { describe, expect, it } from 'vitest';

import { type Candidate, drawMember, FREE_DAYS, PAID_CHANCES, restDays } from './home-draw';

const DAY = '2026-12-28'; // a Monday: a mixed day for both slots
const people = (paid: number, free: number, lastDay: string | null = null): Candidate[] => [
  ...Array.from({ length: paid }, (_, i) => ({ id: `paid-${i}`, paid: true, lastDay })),
  ...Array.from({ length: free }, (_, i) => ({ id: `free-${i}`, paid: false, lastDay })),
];
/** Every point of the draw once: the exact share of each person, without chance. */
function shares(pool: Candidate[], slot: 'sifu' | 'student', day: string, points: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (let i = 0; i < points; i += 1) {
    const id = drawMember(pool, slot, day, () => (i + 0.5) / points)!;
    out[id] = (out[id] ?? 0) + 1;
  }
  return out;
}

describe('drawMember()', () => {
  it('gives a paid member three chances for every one of a free member', () => {
    expect(PAID_CHANCES).toBe(3);
    expect(shares(people(1, 1), 'sifu', DAY, 4)).toEqual({ 'paid-0': 3, 'free-0': 1 });
    expect(shares(people(1, 3), 'student', DAY, 6)).toEqual({ 'paid-0': 3, 'free-0': 1, 'free-1': 1, 'free-2': 1 });
  });

  it('keeps two days a week per slot for free members, unless there are none', () => {
    for (const slot of ['sifu', 'student'] as const) {
      expect(FREE_DAYS[slot]).toHaveLength(2);
      const freeDays = Array.from({ length: 7 }, (_, i) => `2026-12-${20 + i}`).filter((day) => !Object.keys(shares(people(2, 2), slot, day, 8)).some((id) => id.startsWith('paid')));
      expect(freeDays.map((d) => new Date(d).getUTCDay()).sort()).toEqual([...FREE_DAYS[slot]].sort());
      expect(drawMember(people(1, 0), slot, freeDays[0]!, () => 0)).toBe('paid-0');
    }
  });

  it('lets a person rest for half the pool, between two days and two weeks', () => {
    expect([1, 5, 6, 20, 500].map(restDays)).toEqual([2, 2, 3, 10, 14]);
    const pool: Candidate[] = [
      { id: 'yesterday', paid: true, lastDay: '2026-12-27' },
      { id: 'two-days', paid: true, lastDay: '2026-12-26' },
      { id: 'three-days', paid: false, lastDay: '2026-12-25' },
    ];
    expect(shares(pool, 'sifu', DAY, 5)).toEqual({ 'three-days': 5 });
  });

  it('draws nobody when nobody is rested or there is nobody', () => {
    expect(drawMember([], 'sifu', DAY, () => 0)).toBeNull();
    expect(drawMember(people(1, 1, '2026-12-27'), 'sifu', DAY, () => 0)).toBeNull();
  });
});
