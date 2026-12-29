// The draw of the home page's lineage, Sifu and student of the day (owner decision 2026-12-29,
// docs/adr/0107-home-daily-picks.md). The worker runs it on start and every hour (jobs/home-picks.ts):
// it writes one row of daily_pick per slot for the day (UTC) and replaces a pick that may no longer
// be shown. What the page shows of a pick is read from the public views (home-picks.ts).
//
// Who can be drawn: the owner of a public profile with a photo and at least one verified public
// link, who has not left the draw (person.home_picks). A Sifu account fills the Sifu slot, any
// other account the student slot.
//
// The odds (the page states them): a member whose plan includes `home_picks` has PAID_CHANCES
// chances for every one of a free member, and two days a week per slot (FREE_DAYS) are kept for
// free members. This is the only place where a plan decides who is seen; search and the lineages
// never depend on it (ADR 0047). A person rests after a pick (restDays). On a day without a rested
// Sifu the slot shows a master of the archive who has died, never a living person without an account.

import { sql } from 'drizzle-orm';

import type { Database } from '../db';
import { dailyPick, type DailyPickSlot } from '../db/schema/persons';
import { effectivePlansOf } from '../entitlements/access';
import { feature, type PlanCode } from '../entitlements/plans';

/** The chances of a member on a paid plan for every one of a free member. */
export const PAID_CHANCES = 3;
/** The weekdays (UTC, 0 = Sunday) on which only free members are drawn, while any is rested. */
export const FREE_DAYS: Record<'sifu' | 'student', readonly number[]> = { sifu: [2, 6], student: [3, 0] };
const REST_MIN = 2;
const REST_MAX = 14;
const DAY_MS = 86_400_000;

/** A number in [0, 1): Math.random, or a fixed sequence in the tests. */
export type Rng = () => number;

export interface Candidate {
  id: string;
  /** Whether the member's plan has the better odds. */
  paid: boolean;
  /** The last day the person was picked before the day of the draw (YYYY-MM-DD), or null. */
  lastDay: string | null;
}

/** The day of a moment, in UTC. */
export const utcDay = (now: Date): string => now.toISOString().slice(0, 10);

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

/** How many days a person rests after being picked: half the pool, between two days and two weeks. */
export const restDays = (pool: number): number => Math.min(REST_MAX, Math.max(REST_MIN, Math.floor(pool / 2)));

function rested<T extends { lastDay: string | null }>(pool: readonly T[], day: string): T[] {
  const rest = restDays(pool.length);
  return pool.filter((c) => c.lastDay === null || daysBetween(c.lastDay, day) > rest);
}

/** The one shown longest ago; never shown comes first, ties by id. */
function longestAgo<T extends { id: string; lastDay: string | null }>(pool: readonly T[]): T | null {
  return [...pool].sort((a, b) => (a.lastDay ?? '').localeCompare(b.lastDay ?? '') || a.id.localeCompare(b.id))[0] ?? null;
}

/** The member drawn for `slot` on `day`, or null when nobody in the pool is rested. */
export function drawMember(pool: readonly Candidate[], slot: 'sifu' | 'student', day: string, rng: Rng): string | null {
  const ready = rested(pool, day);
  const free = ready.filter((c) => !c.paid);
  const freeDay = FREE_DAYS[slot].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
  const from = freeDay && free.length > 0 ? free : ready;
  const total = from.reduce((sum, c) => sum + (c.paid ? PAID_CHANCES : 1), 0);
  let at = rng() * total;
  for (const c of from) {
    at -= c.paid ? PAID_CHANCES : 1;
    if (at < 0) return c.id;
  }
  return from.at(-1)?.id ?? null;
}

const paidOdds = (plan: PlanCode | undefined) => plan !== undefined && feature('home_picks').values[plan].included;

/** The last day before `day` on which the person or lineage `ref` was picked. */
const lastDay = (column: 'person_id' | 'lineage_id', ref: string, day: string) =>
  sql`(SELECT max(d.day)::text FROM daily_pick d WHERE d.${sql.raw(column)} = ${sql.raw(ref)} AND d.day < ${day}::date)`;

/** The members who can be drawn for a slot. */
async function members(db: Database, slot: 'sifu' | 'student', day: string, now: Date): Promise<Candidate[]> {
  const rows = await db.execute<{ id: string; user_id: string; last_day: string | null }>(sql`
    SELECT p.id::text AS id, u.id::text AS user_id, ${lastDay('person_id', 'p.id', day)} AS last_day
      FROM v_public_person p
      JOIN person pe ON pe.id = p.id AND pe.home_picks AND pe.stewardship = 'self' AND pe.deleted_at IS NULL
      JOIN auth_user u ON u.id = pe.claimed_by_user_id AND NOT u.banned
     WHERE p.photo_id IS NOT NULL AND p.life_status = 'living' AND NOT p.identity_hold
       AND (u.account_type = 'sifu') = ${slot === 'sifu'}
       AND EXISTS (SELECT 1 FROM v_public_edge e WHERE e.status = 'verified' AND (e.student_person_id = p.id OR e.teacher_person_id = p.id))
     ORDER BY p.id`);
  const plans = await effectivePlansOf(
    db,
    rows.rows.map((r) => r.user_id),
    now,
  );
  return rows.rows.map((r) => ({ id: r.id, paid: paidOdds(plans.get(r.user_id)), lastDay: r.last_day }));
}

/** The masters of the archive for a day without a Sifu: they have died and have public students. */
async function archiveMasters(db: Database, day: string) {
  const rows = await db.execute<{ id: string; last_day: string | null; photo: boolean }>(sql`
    SELECT p.id::text AS id, p.photo_id IS NOT NULL AS photo, ${lastDay('person_id', 'p.id', day)} AS last_day
      FROM v_public_person p
      JOIN person pe ON pe.id = p.id AND pe.home_picks
     WHERE p.life_status = 'deceased' AND NOT p.identity_hold
       AND EXISTS (SELECT 1 FROM v_public_edge e WHERE e.status = 'verified' AND e.teacher_person_id = p.id)`);
  return rows.rows.map((r) => ({ id: r.id, photo: r.photo, lastDay: r.last_day }));
}

/** The public lineages, shown in turn; the shared roots of several lineages only when alone. */
async function lineages(db: Database, day: string) {
  const rows = await db.execute<{ id: string; common: boolean; last_day: string | null }>(sql`
    SELECT l.id::text AS id, l.common, ${lastDay('lineage_id', 'l.id', day)} AS last_day
      FROM (SELECT DISTINCT e.lineage_id AS id, e.lineage_common_roots AS common FROM v_public_edge e
             WHERE e.teacher_person_id = e.lineage_root_person_id) l`);
  const own = rows.rows.filter((r) => !r.common);
  return (own.length > 0 ? own : rows.rows).map((r) => ({ id: r.id, lastDay: r.last_day }));
}

/** Whom the slot shows on `day`, or null when nobody can be shown; `keep` stays while eligible. */
async function choose(db: Database, slot: DailyPickSlot, day: string, now: Date, rng: Rng, keep: string | null): Promise<string | null> {
  if (slot === 'lineage') {
    const pool = await lineages(db, day);
    return pool.some((l) => l.id === keep) ? keep : (longestAgo(pool)?.id ?? null);
  }
  const pool = await members(db, slot, day, now);
  if (pool.some((c) => c.id === keep)) return keep;
  if (slot === 'student') return drawMember(pool, slot, day, rng) ?? longestAgo(pool)?.id ?? null;
  const masters = await archiveMasters(db, day);
  if (masters.some((m) => m.id === keep)) return keep;
  const drawn = drawMember(pool, slot, day, rng);
  if (drawn) return drawn;
  const ready = rested(masters, day);
  const master = longestAgo(ready.filter((m) => m.photo)) ?? longestAgo(ready);
  return master?.id ?? longestAgo([...pool, ...masters])?.id ?? null;
}

/**
 * Writes the picks of the day of `now`: draws the slots that have none and replaces a pick that may
 * no longer be shown. Returns how many rows changed. Two runs at once agree (one row per day and slot).
 */
export async function ensureDailyPicks(db: Database, now: Date = new Date(), rng: Rng = Math.random): Promise<{ changed: number }> {
  const day = utcDay(now);
  let changed = 0;
  for (const slot of ['lineage', 'sifu', 'student'] as const) {
    changed += await db.transaction(async (tx) => {
      const inTx = tx as unknown as Database;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`home.picks:${slot}`}))`);
      const found = await tx.execute<{ subject: string }>(sql`
        SELECT coalesce(person_id, lineage_id)::text AS subject FROM daily_pick WHERE day = ${day}::date AND slot = ${slot}`);
      const current = found.rows[0]?.subject ?? null;
      const chosen = await choose(inTx, slot, day, now, rng, current);
      if (chosen === current) return 0;
      await tx.execute(sql`DELETE FROM daily_pick WHERE day = ${day}::date AND slot = ${slot}`);
      if (chosen) await tx.insert(dailyPick).values({ day, slot, personId: slot === 'lineage' ? null : chosen, lineageId: slot === 'lineage' ? chosen : null });
      return 1;
    });
  }
  return { changed };
}
