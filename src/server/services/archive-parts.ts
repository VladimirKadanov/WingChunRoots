// Parts of the system (owner decision 2026-12-12, docs/adr/0095-part-links.md). Two masters can each
// have taught the other: one taught the other Wing Chun, and was taught the long pole back, and
// between them the system became complete. A link of the lineage (teaching_relationship) is the
// whole system and may never close a cycle (plan §6.3; the tree, the ancestor paths and the counts
// rely on it). A part of the system is kept apart, in part_teaching: never an edge of the lineage
// graph, so it may go either way.
//
//   archiveEditor.addLink    with taughtPart: records a part instead of a link (archive-editor.ts)
//   archiveEditor.parts      the parts a record learned and taught, for the staff who keep it
//   archiveEditor.endPart    end a part entered by mistake, with a reason (kept, never deleted)
//   people.parts             public: the parts between a public person and other public people
//
// Who: an archivist or an administrator with a verified second factor, for records the archive keeps
// (no account), as for links. Audited with ids and lengths, never the reason's text.

import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { cacheLife } from 'next/cache';
import * as z from 'zod';

import { writeAudit } from '../audit';
import type { Principal } from '../auth/principal';
import { invalidatePublic, personTag, tagCacheEntry } from '../cache';
import { getDb } from '../db';
import { partTeaching, person } from '../db/schema';
import { LINK_CERTAINTIES } from '../db/schema/common';
import { SLUG_PATTERN } from '../db/schema/persons';
import { type ProfilePartsDto, toPublicProfileParts } from '../dto/public';
import { requireArchiveEditor } from './archive-editor';
import type { RequestMeta } from './context';
import { ServiceError } from './errors';

const NO_RECORD = 'No such record.';
const NO_PART = 'That part is no longer on this record. Reload the page.';
const MEMBER_PART = 'Only a part between two records kept by the archive is ended here.';
const CHECK = 'Check the highlighted fields.';
const REASON = 'Write the reason for ending this part.';

const slug = z.string().min(1).max(120).regex(new RegExp(SLUG_PATTERN), { error: NO_RECORD });

export const archivePartsInput = z.object({ slug });
export const endPartInput = z.object({
  id: z.uuid({ error: NO_PART }),
  reason: z.string().max(4000),
});
export const profilePartsInput = z.object({ slug: z.string().min(1).max(120) });

type Certainty = (typeof LINK_CERTAINTIES)[number];

export interface ArchivePart {
  id: string;
  /** Whether this record taught the part (`taught`) or learned it (`learned`). */
  role: 'taught' | 'learned';
  part: string;
  other: { slug: string; displayName: string };
  fromYear: number | null;
  toYear: number | null;
  certainty: Certainty;
  publicSource: string | null;
  /** Whether this staff member may end it: both records kept by the archive. */
  endable: boolean;
}

export interface ArchivePartsView {
  personId: string;
  slug: string;
  parts: ArchivePart[];
}

const kept = (row: { stewardship: string; claimedBy: string | null }) => row.stewardship !== 'self' && row.claimedBy === null;

/** archiveEditor.parts: the active parts a record learned and taught, the earliest first. */
export async function archiveParts(principal: Principal | null, raw: z.input<typeof archivePartsInput>): Promise<ArchivePartsView> {
  requireArchiveEditor(principal);
  const parsed = archivePartsInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError('NOT_FOUND', NO_RECORD);
  const db = getDb();
  const [row] = await db
    .select({ id: person.id, slug: person.slug })
    .from(person)
    .where(and(eq(person.slug, parsed.data.slug), isNull(person.deletedAt)));
  if (!row) throw new ServiceError('NOT_FOUND', NO_RECORD);
  const result = await db.execute<{
    id: string;
    teacher_person_id: string;
    part: string;
    from_year: number | null;
    to_year: number | null;
    certainty: Certainty;
    public_source: string | null;
    other_slug: string;
    other_name: string | null;
    other_stewardship: string;
    other_claimed: string | null;
    own_stewardship: string;
    own_claimed: string | null;
  }>(sql`
    SELECT pt.id, pt.teacher_person_id, pt.part, pt.from_year, pt.to_year, pt.certainty, pt.public_source,
           o.slug AS other_slug, n.value AS other_name, o.stewardship AS other_stewardship, o.claimed_by_user_id AS other_claimed,
           me.stewardship AS own_stewardship, me.claimed_by_user_id AS own_claimed
      FROM part_teaching pt
      JOIN person me ON me.id = ${row.id}::uuid
      JOIN person o ON o.id = CASE WHEN pt.teacher_person_id = ${row.id}::uuid THEN pt.student_person_id ELSE pt.teacher_person_id END
      LEFT JOIN person_name n ON n.person_id = o.id AND n.is_primary
     WHERE pt.ended_at IS NULL AND (pt.teacher_person_id = ${row.id}::uuid OR pt.student_person_id = ${row.id}::uuid)
     ORDER BY pt.from_year NULLS LAST, pt.created_at`);
  return {
    personId: row.id,
    slug: row.slug,
    parts: result.rows.map((r) => ({
      id: r.id,
      role: r.teacher_person_id === row.id ? 'taught' : 'learned',
      part: r.part,
      other: { slug: r.other_slug, displayName: r.other_name ?? r.other_slug },
      fromYear: r.from_year,
      toYear: r.to_year,
      certainty: r.certainty,
      publicSource: r.public_source,
      endable: kept({ stewardship: r.own_stewardship, claimedBy: r.own_claimed }) && kept({ stewardship: r.other_stewardship, claimedBy: r.other_claimed }),
    })),
  };
}

/** archiveEditor.endPart: a part entered by mistake ends, with the reason; the row stays. */
export async function endArchivePart(principal: Principal | null, raw: z.input<typeof endPartInput>, meta: RequestMeta): Promise<{ id: string; changed: boolean }> {
  const p = requireArchiveEditor(principal);
  const parsed = endPartInput.safeParse(raw);
  if (!parsed.success) {
    if (parsed.error.issues.some((i) => i.path[0] === 'id')) throw new ServiceError('NOT_FOUND', NO_PART);
    throw new ServiceError('BAD_REQUEST', CHECK, { reason: 'Use at most 2000 characters.' });
  }
  const reason = parsed.data.reason.normalize('NFC').replace(/\r\n?/g, '\n').trim();
  if (!reason) throw new ServiceError('BAD_REQUEST', CHECK, { reason: REASON });
  if (reason.length > 2000) throw new ServiceError('BAD_REQUEST', CHECK, { reason: 'Use at most 2000 characters.' });
  const outcome = await getDb().transaction(async (tx) => {
    const [row] = await tx
      .select({ id: partTeaching.id, teacherPersonId: partTeaching.teacherPersonId, studentPersonId: partTeaching.studentPersonId, endedAt: partTeaching.endedAt })
      .from(partTeaching)
      .where(eq(partTeaching.id, parsed.data.id))
      .for('update');
    if (!row) throw new ServiceError('NOT_FOUND', NO_PART);
    if (row.endedAt) return { row, changed: false };
    const ends = await tx
      .select({ stewardship: person.stewardship, claimedBy: person.claimedByUserId })
      .from(person)
      .where(or(eq(person.id, row.teacherPersonId), eq(person.id, row.studentPersonId)));
    if (ends.length !== 2 || !ends.every(kept)) throw new ServiceError('FORBIDDEN', MEMBER_PART);
    const now = new Date();
    await tx.update(partTeaching).set({ endedAt: now, endedByUserId: p.user.id, endReason: reason, updatedAt: now }).where(eq(partTeaching.id, row.id));
    await writeAudit(tx, {
      action: 'person.part_end',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      subjectType: 'part_teaching',
      subjectId: row.id,
      before: { ended: false },
      after: { ended: true, archiveEditor: true, teacherPersonId: row.teacherPersonId, studentPersonId: row.studentPersonId },
      reason,
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
    });
    return { row, changed: true };
  });
  if (outcome.changed) invalidatePublic([personTag(outcome.row.teacherPersonId), personTag(outcome.row.studentPersonId)], 'procedure');
  return { id: outcome.row.id, changed: outcome.changed };
}

async function cachedProfileParts(slugValue: string): Promise<ProfilePartsDto | null> {
  'use cache';
  cacheLife('minutes');
  const db = getDb();
  const found = await db.execute<{ id: string }>(sql`SELECT id FROM v_public_person WHERE slug = ${slugValue} LIMIT 1`);
  const me = found.rows[0];
  if (!me) return null;
  // Both people public (v_public_person: shown, not taken down); the other person's tag too, so a
  // change on either side reaches this answer.
  const rows = await db.execute<{
    id: string;
    teacher_person_id: string;
    other_id: string;
    part: string;
    from_year: number | null;
    to_year: number | null;
    certainty: Certainty;
    public_source: string | null;
    other_slug: string;
    other_name: string;
  }>(sql`
    SELECT pt.id, pt.teacher_person_id, o.id AS other_id, pt.part, pt.from_year, pt.to_year, pt.certainty, pt.public_source,
           o.slug AS other_slug, o.display_name AS other_name
      FROM part_teaching pt
      JOIN v_public_person o ON o.id = CASE WHEN pt.teacher_person_id = ${me.id}::uuid THEN pt.student_person_id ELSE pt.teacher_person_id END
     WHERE pt.ended_at IS NULL AND (pt.teacher_person_id = ${me.id}::uuid OR pt.student_person_id = ${me.id}::uuid)
     ORDER BY pt.from_year NULLS LAST, lower(pt.part), pt.id`);
  tagCacheEntry([personTag(me.id), ...rows.rows.map((r) => personTag(r.other_id))]);
  const out: ProfilePartsDto = { learned: [], taught: [] };
  for (const r of rows.rows) {
    const item = {
      id: r.id,
      part: r.part,
      person: { slug: r.other_slug, displayName: r.other_name },
      fromYear: r.from_year,
      toYear: r.to_year,
      certainty: r.certainty,
      publicSource: r.public_source,
    };
    (r.teacher_person_id === me.id ? out.taught : out.learned).push(item);
  }
  return toPublicProfileParts(out);
}

/** people.parts: the parts of the system between a public person and other public people; NOT_FOUND for anyone not public. */
export async function profileParts(_principal: Principal | null, raw: z.input<typeof profilePartsInput>): Promise<ProfilePartsDto> {
  const parsed = profilePartsInput.safeParse(raw);
  if (!parsed.success || !new RegExp(SLUG_PATTERN).test(parsed.data.slug)) throw new ServiceError('NOT_FOUND', 'No such person.');
  const answer = await cachedProfileParts(parsed.data.slug);
  if (!answer) throw new ServiceError('NOT_FOUND', 'No such person.');
  return answer;
}
