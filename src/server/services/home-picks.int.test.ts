// The Sifu and student of the day (ADR 0107): who the draw may pick, what the public answer shows of
// them, how a member leaves it, and what the worker's hourly run changes. Seeded demo data: one
// Sifu account and one student account have a photo, today's picks.

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../auth/principal';
import { setTestAuthEnv, stopAuthTestDatabase } from '../auth/test-support';
import { getDb } from '../db';
import { createTestDatabase, type TestDatabase } from '../db/testing';
import { homePicksHandler } from '../jobs/home-picks';
import { ensureDailyPicks, utcDay } from './home-draw';
import { homePicks, myHomePicks, setHomePicks } from './home-picks';
import { member, meta, principalOf } from './relationships.test-support';

vi.mock('next/cache', () => ({
  cacheTag: () => undefined,
  cacheLife: () => undefined,
  revalidateTag: () => undefined,
  updateTag: () => undefined,
}));

let testDb: TestDatabase | undefined;

beforeAll(async () => {
  setTestAuthEnv();
  testDb = await createTestDatabase({ seed: true });
  process.env.DATABASE_URL = testDb.url;
  delete (globalThis as { __wcrAuth?: unknown }).__wcrAuth;
});

afterAll(async () => {
  await stopAuthTestDatabase(testDb);
});

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000);
const picksOf = async (day: Date) => {
  const r = await getDb().execute<{ slot: string; slug: string }>(sql`
    SELECT d.slot, coalesce(p.slug, l.slug) AS slug FROM daily_pick d LEFT JOIN person p ON p.id = d.person_id LEFT JOIN lineage l ON l.id = d.lineage_id
     WHERE d.day = ${utcDay(day)}::date`);
  return Object.fromEntries(r.rows.map((x) => [x.slot, x.slug]));
};
async function principalOfSlug(slug: string): Promise<Principal> {
  const r = await getDb().execute<{ id: string; email: string }>(sql`SELECT u.id::text AS id, u.email FROM person p JOIN auth_user u ON u.id = p.claimed_by_user_id WHERE p.slug = ${slug}`);
  return principalOf({ id: r.rows[0]!.id, email: r.rows[0]!.email } as never);
}
async function givePhoto(slug: string): Promise<void> {
  await getDb().execute(sql`
    WITH ph AS (
      INSERT INTO person_photo (person_id, storage_key, sha256, width, height, size_bytes)
      SELECT p.id, 'photos/' || md5(p.slug) || left(md5(p.id::text), 16), md5(p.slug) || md5(p.slug), 512, 512, 1000 FROM person p WHERE p.slug = ${slug}
      RETURNING id, person_id)
    UPDATE person SET photo_id = ph.id FROM ph WHERE person.id = ph.person_id`);
}

describe('the picks of the day (ADR 0107)', () => {
  it('shows the seeded picks from the public record: photo, facts and the path from the earliest teacher', async () => {
    const picks = await homePicks();
    expect(picks.sifu).toMatchObject({ slug: 'demo-pro-sifu-8', living: true, years: null });
    expect(picks.student).toMatchObject({ slug: 'demo-two-lineages', living: true });
    for (const person of [picks.sifu!, picks.student!]) {
      expect(person.photo).not.toBeNull();
      expect(person.path.at(-1)!.id).toBe(person.id);
      expect(person.links).toHaveLength(person.path.length - 1);
      expect(person.path.length).toBeGreaterThan(1);
      for (let i = 1; i < person.path.length; i += 1) {
        const edge = await getDb().execute(sql`SELECT 1 FROM v_public_edge WHERE teacher_person_id = ${person.path[i - 1]!.id}::uuid AND student_person_id = ${person.path[i]!.id}::uuid`);
        expect(edge.rows.length, `${person.slug}, step ${i}`).toBeGreaterThan(0);
      }
    }
    expect(picks.sifu!.students).toBeGreaterThan(0);
    expect(picks.earlier.map((e) => e.person.slug)).toEqual(['demo-cjk-name', 'demo-converging', 'demo-hub-b', 'demo-root-b']);
    expect(picks.earlier.every((e) => e.person.photo !== null && e.day < utcDay(new Date()))).toBe(true);
    expect(JSON.stringify(picks)).not.toMatch(/user|email|plan|birthDate/i);
  });

  it('keeps picks that may still be shown, and shows the newest ones until the next draw', async () => {
    expect(await ensureDailyPicks(getDb())).toEqual({ changed: 0 });
    expect((await homePicks(inDays(1))).sifu?.slug).toBe('demo-pro-sifu-8');
  });

  it('draws the next day: another lineage, a master of the archive while the only Sifu rests, never a living person without an account', async () => {
    const day = inDays(1);
    expect(await ensureDailyPicks(getDb(), day)).toEqual({ changed: 3 });
    const picks = await picksOf(day);
    expect(picks.lineage).toBe('demo-lineage-c'); // shown longest ago
    expect(picks.student).toBe('demo-two-lineages'); // the only student there is
    const master = await getDb().execute<{ life_status: string }>(sql`SELECT life_status FROM v_public_person WHERE slug = ${picks.sifu!}`);
    expect(master.rows).toEqual([{ life_status: 'deceased' }]);
    expect((await homePicks(day)).sifu).toMatchObject({ slug: picks.sifu, living: false });
    expect(await ensureDailyPicks(getDb(), day)).toEqual({ changed: 0 });
  });

  it('draws among the members with a public profile, a photo and a verified link, by their plan', async () => {
    await givePhoto('demo-hub-a');
    await givePhoto('demo-b-166');
    // Rested by then. Student slot: free (hub-a) and paid (two-lineages, b-166) in id order; Sundays and Wednesdays are for free members.
    let day = inDays(20);
    while ([0, 3].includes(day.getUTCDay())) day = new Date(day.getTime() + 86_400_000);
    const drawn: Record<string, number> = {};
    for (let i = 0; i < 7; i += 1) {
      await getDb().execute(sql`DELETE FROM daily_pick WHERE day = ${utcDay(day)}::date`);
      await ensureDailyPicks(getDb(), day, () => (i + 0.5) / 7);
      const slug = (await picksOf(day)).student!;
      drawn[slug] = (drawn[slug] ?? 0) + 1;
    }
    const plans = await getDb().execute<{ slug: string; paid: boolean }>(sql`
      SELECT p.slug, EXISTS (SELECT 1 FROM entitlement_grant g WHERE g.subject_user_id = p.claimed_by_user_id AND g.revoked_at IS NULL
                AND g.starts_at <= ${day.toISOString()}::timestamptz AND (g.ends_at IS NULL OR g.ends_at > ${day.toISOString()}::timestamptz)) AS paid
        FROM person p WHERE p.slug IN ('demo-hub-a', 'demo-b-166', 'demo-two-lineages')`);
    const total = plans.rows.reduce((n, p) => n + (p.paid ? 3 : 1), 0);
    if (total === 7) expect(drawn).toEqual({ 'demo-hub-a': 1, 'demo-b-166': 3, 'demo-two-lineages': 3 });
    else expect(Object.keys(drawn).length).toBeGreaterThan(1);

    while (day.getUTCDay() !== 0) day = new Date(day.getTime() + 86_400_000);
    await getDb().execute(sql`DELETE FROM daily_pick WHERE day >= ${utcDay(inDays(2))}::date`);
    await ensureDailyPicks(getDb(), day, () => 0.99);
    const free = plans.rows.filter((p) => !p.paid).map((p) => p.slug);
    expect(free).toContain((await picksOf(day)).student);
  });

  it('lets a member leave on any plan: audited, off the page at once, and replaced by the next run', async () => {
    const own = await principalOfSlug('demo-pro-sifu-8');
    expect(await myHomePicks(own)).toEqual({ join: true, ready: true });
    expect(await setHomePicks(own, { join: false }, meta)).toEqual({ join: false, ready: true });
    expect((await homePicks()).sifu?.slug).not.toBe('demo-pro-sifu-8');
    const audited = await getDb().execute(sql`SELECT after FROM audit_log WHERE action = 'person.home_picks'`);
    expect(audited.rows).toEqual([{ after: { join: false } }]);

    const tags: string[][] = [];
    const lines: string[] = [];
    const run = homePicksHandler(getDb(), (line) => lines.push(line), async (t) => void tags.push(t));
    await run([{ id: 'job', data: {}, retryCount: 0, retryLimit: 3 } as never]);
    expect((await picksOf(new Date())).sifu).not.toBe('demo-pro-sifu-8');
    expect(tags).toEqual([['home-picks']]);
    expect(lines).toEqual(['home.picks: 1 pick(s) changed']);
    // Nothing to change: the cache stays, except after an attempt that may have failed to drop it.
    await run([{ id: 'job', data: {}, retryCount: 0, retryLimit: 3 } as never]);
    expect(tags).toHaveLength(1);
    await run([{ id: 'job', data: {}, retryCount: 1, retryLimit: 3 } as never]);
    expect(tags).toHaveLength(2);
    expect(await setHomePicks(own, { join: true }, meta)).toEqual({ join: true, ready: true });
  });

  it('says when a profile cannot be drawn yet', async () => {
    const m = await member('home-picks');
    expect(await myHomePicks(m.principal)).toEqual({ join: true, ready: false });
  });
});
