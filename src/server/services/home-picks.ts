// The home page's Sifu and student of the day and the picks of the days before (owner decision
// 2026-12-29, docs/adr/0107-home-daily-picks.md). home-draw.ts decides who is picked; this reads
// what the page shows of them, and lets a member leave the draw:
//
//   home.picks               public: the people of the day and "Earlier this week"
//   profile.homePicks        the account's own choice
//   profile.setHomePicks     join or leave the draw, on any plan; audited
//
// Only the public record is shown (v_public_*), read again on every answer: a person who is no longer
// public, took down the photo or left the draw disappears at once, also from the days before. The
// answer is the same for every viewer, so it is cached for minutes, tagged home-picks and
// person:<id> of everyone in it. The rank and the school follow the featured profile (ADR 0047).

import { and, eq, isNull, sql } from 'drizzle-orm';
import { cacheLife } from 'next/cache';
import * as z from 'zod';

import { eraLine } from '@/lib/era-line';

import { writeAudit } from '../audit';
import { requireUser } from '../auth/guards';
import type { Principal } from '../auth/principal';
import { HOME_PICKS_TAG, invalidatePublic, personTag, tagCacheEntry } from '../cache';
import { getDb, getPublicDb } from '../db';
import { person } from '../db/schema';
import { type HomePersonDto, type HomePicksDto, toPublicHomePicks } from '../dto/home';
import type { Executor } from '../entitlements/access';
import type { RequestMeta } from './context';
import { ServiceError } from './errors';
import { featuredSearchCards } from './featured-profile';
import { utcDay } from './home-draw';
import { photoDto, photoOf, publicPhotoRefs } from './photo-refs';

/** How many earlier picks the page shows, and how many days back they (and a missing pick) go. */
export const EARLIER_MAX = 5;
const LOOK_BACK_DAYS = 14;
/** How far up the path to the earliest teacher is read (ADR 0096: as deep as the lineage view). */
const PATH_MAX = 32;

interface PickRow extends Record<string, unknown> {
  day: string;
  slot: 'sifu' | 'student';
  id: string;
  slug: string;
  display_name: string;
  photo_id: string | null;
  photo_sha256: string | null;
}

interface PersonRow extends Record<string, unknown> {
  alt_names: { value: string; script: string | null; lang: string | null }[] | null;
  city_name: string | null;
  life_status: string;
  era_text: string | null;
  birth_year: number | null;
  death_year: number | null;
  teaching_since: number | null;
  training_since: number | null;
  students: number;
  teaching_students: number;
  root_of: string | null;
}

interface StepRow extends Record<string, unknown> {
  id: string;
  slug: string;
  display_name: string;
  depth: number;
  status: 'verified' | 'in_arbitration' | null;
  certainty: 'documented' | 'traditional' | 'disputed' | null;
  lineage_name: string | null;
  root_id: string | null;
}

async function personOfTheDay(pick: PickRow): Promise<HomePersonDto | null> {
  const db = getPublicDb();
  const [facts, steps, cards] = await Promise.all([
    db.execute<PersonRow>(sql`
      SELECT p.alt_names, p.city_name, p.life_status, p.era_text, p.birth_year, p.death_year,
             (SELECT min(left(per->>'startsOn', 4))::int FROM v_public_edge e, jsonb_array_elements(e.periods) per WHERE e.teacher_person_id = p.id) AS teaching_since,
             (SELECT min(left(per->>'startsOn', 4))::int FROM v_public_edge e, jsonb_array_elements(e.periods) per WHERE e.student_person_id = p.id) AS training_since,
             (SELECT count(DISTINCT e.student_person_id)::int FROM v_public_edge e WHERE e.teacher_person_id = p.id AND e.status = 'verified') AS students,
             (SELECT count(DISTINCT e.student_person_id)::int FROM v_public_edge e WHERE e.teacher_person_id = p.id AND e.status = 'verified'
                AND EXISTS (SELECT 1 FROM v_public_edge x WHERE x.teacher_person_id = e.student_person_id AND x.status = 'verified')) AS teaching_students,
             (SELECT min(e.lineage_name) FROM v_public_edge e WHERE e.teacher_person_id = p.id AND e.lineage_root_person_id = p.id) AS root_of
        FROM v_public_person p WHERE p.id = ${pick.id}::uuid`),
    // One link up at a time: the display-primary one, else a verified one, never in a circle.
    db.execute<StepRow>(sql`
      WITH RECURSIVE up AS (
        SELECT ${pick.id}::uuid AS id, 0 AS depth, ARRAY[${pick.id}::uuid] AS seen,
               NULL::text AS status, NULL::text AS certainty, NULL::text AS lineage_name, NULL::uuid AS root_id
        UNION ALL
        SELECT e.teacher_person_id, up.depth + 1, up.seen || e.teacher_person_id, e.status, e.certainty, e.lineage_name, e.lineage_root_person_id
          FROM up CROSS JOIN LATERAL (
            SELECT x.* FROM v_public_edge x
             WHERE x.student_person_id = up.id AND x.teacher_person_id <> ALL (up.seen)
             ORDER BY x.is_display_primary DESC, (x.status = 'verified') DESC, x.id LIMIT 1) e
         WHERE up.depth < ${PATH_MAX}
      )
      SELECT up.id::text AS id, p.slug, p.display_name, up.depth, up.status, up.certainty, up.lineage_name, up.root_id::text AS root_id
        FROM up JOIN v_public_person p ON p.id = up.id ORDER BY up.depth DESC`),
    featuredSearchCards(getDb(), [pick.id]),
  ]);
  const row = facts.rows[0];
  if (!row) return null;
  const photos = await publicPhotoRefs(
    db,
    steps.rows.map((s) => s.id),
  );
  tagCacheEntry(steps.rows.map((s) => personTag(s.id)));
  const other = (row.alt_names ?? []).find((n) => n.script && n.script !== 'Latn' && n.lang);
  const card = cards.get(pick.id);
  const above = steps.rows.slice(0, -1);
  const top = above[0];
  const lineageName = above.at(-1)?.lineage_name ?? row.root_of;
  return {
    id: pick.id,
    slug: pick.slug,
    displayName: pick.display_name,
    original: other ? { text: other.value, lang: other.lang! } : null,
    photo: pick.photo_id && pick.photo_sha256 ? photoDto(pick.photo_id, pick.photo_sha256) : null,
    city: row.city_name,
    living: row.life_status === 'living',
    years: eraLine(row.birth_year, row.death_year, row.era_text),
    rank: card?.rank ?? null,
    school: card?.school ?? null,
    teachingSince: row.teaching_since,
    trainingSince: row.training_since,
    students: row.students,
    teachingStudents: row.teaching_students,
    lineage: lineageName ? { name: lineageName } : null,
    fromFounder: top ? top.root_id === top.id : row.root_of !== null,
    path: steps.rows.map((s) => ({ id: s.id, slug: s.slug, displayName: s.display_name, photo: photoOf(photos.get(s.id)) })),
    links: above.map((s) => ({ status: s.status!, certainty: s.certainty })),
  };
}

async function cachedHomePicks(day: string): Promise<HomePicksDto> {
  'use cache';
  cacheLife('minutes');
  // Who was picked (and whether they are still in the draw) is not in the public views; what is
  // shown of them is. A picked member has a photo; only a master of the archive may be without one.
  const rows = await getDb().execute<PickRow>(sql`
    SELECT d.day::text AS day, d.slot, p.id::text AS id, p.slug, p.display_name, p.photo_id::text AS photo_id, p.photo_sha256
      FROM daily_pick d
      JOIN v_public_person p ON p.id = d.person_id AND NOT p.identity_hold AND (p.photo_id IS NOT NULL OR p.life_status = 'deceased')
      JOIN person pe ON pe.id = p.id AND pe.home_picks
     WHERE d.slot IN ('sifu', 'student') AND d.day <= ${day}::date AND d.day > ${day}::date - ${LOOK_BACK_DAYS}::int
     ORDER BY d.day DESC, d.slot`);
  tagCacheEntry([HOME_PICKS_TAG, ...rows.rows.map((r) => personTag(r.id))]);
  // The newest pick that may be shown: yesterday's until the worker has drawn today's.
  const sifu = rows.rows.find((r) => r.slot === 'sifu') ?? null;
  const student = rows.rows.find((r) => r.slot === 'student') ?? null;
  const shown = new Set([sifu?.id, student?.id]);
  const earlier: HomePicksDto['earlier'] = [];
  for (const r of rows.rows) {
    if (shown.has(r.id) || r.day === day || earlier.length === EARLIER_MAX) continue;
    shown.add(r.id);
    earlier.push({
      day: r.day,
      slot: r.slot,
      person: { id: r.id, slug: r.slug, displayName: r.display_name, photo: r.photo_id && r.photo_sha256 ? photoDto(r.photo_id, r.photo_sha256) : null },
    });
  }
  const [sifuOfTheDay, studentOfTheDay] = await Promise.all([sifu && personOfTheDay(sifu), student && personOfTheDay(student)]);
  return toPublicHomePicks({ sifu: sifuOfTheDay, student: studentOfTheDay, earlier });
}

/** home.picks: the Sifu and the student of the day and the picks of the days before. */
export async function homePicks(now: Date = new Date()): Promise<HomePicksDto> {
  return cachedHomePicks(utcDay(now));
}

// --- The member's own choice -------------------------------------------------------------------------

const NO_PROFILE = 'You have no profile yet. Finish setting up your profile first.';
export const setHomePicksInput = z.object({ join: z.boolean() });

export interface OwnHomePicks {
  /** Whether the member may be picked. */
  join: boolean;
  /** Whether the profile can be picked now: public, with a photo and a verified link. */
  ready: boolean;
}

async function ownPicks(db: Executor, userId: string): Promise<{ id: string; join: boolean; ready: boolean } | null> {
  const [row] = await db
    .select({
      id: person.id,
      join: person.homePicks,
      ready: sql<boolean>`EXISTS (SELECT 1 FROM v_public_person p WHERE p.id = "person"."id" AND p.photo_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM v_public_edge e WHERE e.status = 'verified' AND (e.student_person_id = p.id OR e.teacher_person_id = p.id)))`,
    })
    .from(person)
    .where(and(eq(person.claimedByUserId, userId), isNull(person.deletedAt)));
  return row ?? null;
}

/** profile.homePicks: the account's own choice. */
export async function myHomePicks(principal: Principal | null): Promise<OwnHomePicks> {
  const p = requireUser(principal);
  const own = await ownPicks(getDb(), p.user.id);
  if (!own) throw new ServiceError('NOT_FOUND', NO_PROFILE);
  return { join: own.join, ready: own.ready };
}

/** profile.setHomePicks: join or leave the draw; leaving also takes the profile off the page now. */
export async function setHomePicks(principal: Principal | null, raw: z.input<typeof setHomePicksInput>, meta: RequestMeta): Promise<OwnHomePicks> {
  const p = requireUser(principal);
  const parsed = setHomePicksInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError('BAD_REQUEST', 'Choose whether you can be picked.', { join: 'Choose whether you can be picked.' });
  const { join } = parsed.data;
  const result = await getDb().transaction(async (tx) => {
    const own = await ownPicks(tx, p.user.id);
    if (!own) throw new ServiceError('NOT_FOUND', NO_PROFILE);
    if (own.join !== join) {
      await tx.update(person).set({ homePicks: join, updatedAt: new Date() }).where(eq(person.id, own.id));
      await writeAudit(tx, {
        action: 'person.home_picks',
        actorUserId: p.user.id,
        actorRole: p.user.role,
        requestId: meta.requestId,
        ipHmac: meta.ipHmac,
        subjectType: 'person',
        subjectId: own.id,
        before: { join: own.join },
        after: { join },
      });
    }
    return { personId: own.id, changed: own.join !== join, ready: own.ready };
  });
  if (result.changed) invalidatePublic([personTag(result.personId), HOME_PICKS_TAG], 'procedure');
  return { join, ready: result.ready };
}
