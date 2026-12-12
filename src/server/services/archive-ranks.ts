// Ranks of a record kept by the archive (tester feedback 2026-12-12, docs/adr/0094-archive-ranks.md).
// A historical teacher has no account and no teacher who could write their passport, so nobody could
// record their rank: the passport's ranks are written by the student's teacher or an organization's
// admin (passport.ts). Here the archivists and administrators who keep the archive do it for a record
// without an owner, each rank with an optional date and a description (what it means, where it is
// recorded), shown on the public profile as "Recorded by the archive".
//
//   archiveEditor.ranks     the ranks the archive recorded on the record, the latest first
//   archiveEditor.setRanks  the whole list: a row with an id changes that rank, a row without one adds
//                           a rank, a saved rank left out is withdrawn (kept, shown to nobody, D08)
//
// Who: an archivist or an administrator with a verified second factor, and only for a record no
// account owns (archive-media.ts's rule). Only ranks with by_archive are touched: a rank a teacher or
// an organization wrote stays theirs. Audited with ids and counts, never a rank or a description.

import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import * as z from 'zod';

import { formatPartialDate, parsePartialDate, todayUtc } from '../../lib/partial-date';
import { storedPrefix } from '../../lib/passport-time';
import { writeAudit } from '../audit';
import type { Principal } from '../auth/principal';
import { invalidatePublic, personTag } from '../cache';
import { getDb } from '../db';
import { passportRank, person } from '../db/schema';
import { ARCHIVE_RANKS_MAX, PASSPORT_RANK_DESCRIPTION_MAX, PASSPORT_TEXT_MAX } from '../db/schema/common';
import { SLUG_PATTERN } from '../db/schema/persons';
import type { Executor } from '../entitlements/access';
import { requireArchiveEditor } from './archive-editor';
import type { RequestMeta } from './context';
import { ServiceError } from './errors';

/** The earliest year of a rank the archive records (as the record's years, ADR 0093). */
export const ARCHIVE_RANK_EARLIEST_YEAR = 1600;

const NO_RECORD = 'No such record.';
const MEMBER_RECORD = 'This is a member’s own record. Its ranks are recorded by its teachers and organizations.';
const CHECK = 'Check the highlighted fields.';
const RANK_MESSAGE = `Enter the rank, at most ${PASSPORT_TEXT_MAX} characters.`;
const DATE_MESSAGE = 'Enter a year (1950), a month (1950-05) or a day (1950-05-12), or leave it empty.';
const DESCRIPTION_MESSAGE = `At most ${PASSPORT_RANK_DESCRIPTION_MAX} characters.`;
const TOO_MANY = `Add at most ${ARCHIVE_RANKS_MAX} ranks.`;
const NO_RANK = 'That rank is no longer on this record. Reload the page.';

export const archiveRanksInput = z.object({
  slug: z.string().min(1).max(120).regex(new RegExp(SLUG_PATTERN), { error: NO_RECORD }),
});

export const archiveSetRanksInput = z.object({
  personId: z.uuid({ error: NO_RECORD }),
  ranks: z
    .array(
      z.object({
        id: z.uuid().nullish(),
        rank: z.string().max(PASSPORT_TEXT_MAX * 4),
        date: z.string().max(40).nullish(),
        description: z.string().max(PASSPORT_RANK_DESCRIPTION_MAX * 4).nullish(),
      }),
    )
    .max(ARCHIVE_RANKS_MAX, { error: TOO_MANY }),
});

export interface ArchiveRank {
  id: string;
  rank: string;
  /** "1950", "1950-05" or "1950-05-12" as recorded; null when unknown. */
  date: string | null;
  /** "1950", "May 1950", "12 May 1950" or "Date not recorded". */
  dateText: string;
  description: string | null;
}

export interface ArchiveRanksView {
  personId: string;
  slug: string;
  /** Whether this staff member may change them: a record without an owner, kept by the archive. */
  editable: boolean;
  refusal: string | null;
  ranks: ArchiveRank[];
  max: number;
}

const oneLine = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
/** A description keeps its line breaks (at most one empty line), not its outer spaces. */
const paragraphs = (value: string | null | undefined) =>
  (value ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

async function recordOf(db: Executor, where: ReturnType<typeof eq>, lock = false) {
  const query = db
    .select({ id: person.id, slug: person.slug, stewardship: person.stewardship, claimedBy: person.claimedByUserId })
    .from(person)
    .where(and(where, isNull(person.deletedAt)));
  const [row] = lock ? await query.for('update') : await query;
  return row ?? null;
}

const kept = (row: { stewardship: string; claimedBy: string | null }) => row.stewardship !== 'self' && row.claimedBy === null;

async function ranksOf(db: Executor, personId: string): Promise<ArchiveRank[]> {
  const rows = await db
    .select({ id: passportRank.id, rank: passportRank.rank, on: passportRank.on, precision: passportRank.precision, description: passportRank.description })
    .from(passportRank)
    .where(and(eq(passportRank.personId, personId), eq(passportRank.byArchive, true), eq(passportRank.status, 'active')))
    .orderBy(desc(passportRank.on), desc(passportRank.createdAt));
  return rows.map((r) => {
    const date = storedPrefix(r.on, r.precision);
    return { id: r.id, rank: r.rank, date, dateText: date ? formatPartialDate(date) : 'Date not recorded', description: r.description };
  });
}

/** archiveEditor.ranks: the ranks the archive recorded on a record, for the staff who keep it. */
export async function archiveRanks(principal: Principal | null, raw: z.input<typeof archiveRanksInput>): Promise<ArchiveRanksView> {
  requireArchiveEditor(principal);
  const parsed = archiveRanksInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError('NOT_FOUND', NO_RECORD);
  const db = getDb();
  const row = await recordOf(db, eq(person.slug, parsed.data.slug));
  if (!row) throw new ServiceError('NOT_FOUND', NO_RECORD);
  return {
    personId: row.id,
    slug: row.slug,
    editable: kept(row),
    refusal: kept(row) ? null : MEMBER_RECORD,
    ranks: await ranksOf(db, row.id),
    max: ARCHIVE_RANKS_MAX,
  };
}

interface CleanRank {
  id: string | null;
  rank: string;
  on: string | null;
  precision: 'year' | 'month' | 'day' | 'unknown';
  description: string | null;
}

/** The rows as they are stored, or BAD_REQUEST naming each wrong field (`ranks.<i>.<field>`). */
function cleanRanks(rows: z.output<typeof archiveSetRanksInput>['ranks']): CleanRank[] {
  const fields: Record<string, string> = {};
  const today = todayUtc();
  const out = rows.map((row, i): CleanRank => {
    const rank = oneLine(row.rank);
    if (rank.length < 1 || rank.length > PASSPORT_TEXT_MAX) fields[`ranks.${i}.rank`] = RANK_MESSAGE;
    const description = paragraphs(row.description);
    if (description.length > PASSPORT_RANK_DESCRIPTION_MAX) fields[`ranks.${i}.description`] = DESCRIPTION_MESSAGE;
    const rawDate = (row.date ?? '').trim();
    let on: string | null = null;
    let precision: CleanRank['precision'] = 'unknown';
    if (rawDate !== '') {
      const parsed = parsePartialDate(rawDate);
      if (!parsed || Number(parsed.firstDay.slice(0, 4)) < ARCHIVE_RANK_EARLIEST_YEAR) fields[`ranks.${i}.date`] = DATE_MESSAGE;
      else if (parsed.firstDay > today) fields[`ranks.${i}.date`] = 'The date is after today. Enter the date it was given.';
      else {
        on = parsed.firstDay;
        precision = parsed.precision;
      }
    }
    return { id: row.id ?? null, rank, on, precision, description: description || null };
  });
  const ids = out.flatMap((r) => (r.id ? [r.id] : []));
  if (new Set(ids).size !== ids.length) throw new ServiceError('BAD_REQUEST', NO_RANK, { ranks: NO_RANK });
  if (Object.keys(fields).length > 0) throw new ServiceError('BAD_REQUEST', CHECK, fields);
  return out;
}

/**
 * archiveEditor.setRanks: the ranks the archive records on a record without an owner, replacing the
 * saved list. A saved rank left out is withdrawn, never deleted (DEFAULT D08); an unchanged row is
 * not written again.
 */
export async function setArchiveRanks(
  principal: Principal | null,
  raw: z.input<typeof archiveSetRanksInput>,
  meta: RequestMeta,
): Promise<{ personId: string; slug: string; ranks: ArchiveRank[]; changed: boolean }> {
  const p = requireArchiveEditor(principal);
  const parsed = archiveSetRanksInput.safeParse(raw);
  if (!parsed.success) {
    if (parsed.error.issues.some((i) => i.path[0] === 'personId')) throw new ServiceError('NOT_FOUND', NO_RECORD);
    const tooMany = parsed.error.issues.some((i) => i.path.length === 1 && i.path[0] === 'ranks');
    throw new ServiceError('BAD_REQUEST', tooMany ? TOO_MANY : CHECK, { ranks: tooMany ? TOO_MANY : CHECK });
  }
  const clean = cleanRanks(parsed.data.ranks);
  const outcome = await getDb().transaction(async (tx) => {
    const row = await recordOf(tx, eq(person.id, parsed.data.personId), true);
    if (!row) throw new ServiceError('NOT_FOUND', NO_RECORD);
    if (!kept(row)) throw new ServiceError('FORBIDDEN', MEMBER_RECORD);
    const before = await tx
      .select({ id: passportRank.id, rank: passportRank.rank, on: passportRank.on, precision: passportRank.precision, description: passportRank.description })
      .from(passportRank)
      .where(and(eq(passportRank.personId, row.id), eq(passportRank.byArchive, true), eq(passportRank.status, 'active')));
    const saved = new Map(before.map((r) => [r.id, r]));
    if (clean.some((r) => r.id !== null && !saved.has(r.id))) throw new ServiceError('BAD_REQUEST', NO_RANK, { ranks: NO_RANK });
    const now = new Date();
    let added = 0;
    let edited = 0;
    for (const r of clean) {
      const old = r.id ? saved.get(r.id) : undefined;
      if (!old) {
        await tx.insert(passportRank).values({
          personId: row.id,
          rank: r.rank,
          on: r.on,
          precision: r.precision,
          description: r.description,
          byArchive: true,
          visibility: 'public',
          createdByUserId: p.user.id,
        });
        added++;
      } else if (old.rank !== r.rank || old.on !== r.on || old.precision !== r.precision || old.description !== r.description) {
        await tx.update(passportRank).set({ rank: r.rank, on: r.on, precision: r.precision, description: r.description, updatedAt: now }).where(eq(passportRank.id, old.id));
        edited++;
      }
    }
    const kept_ = new Set(clean.flatMap((r) => (r.id ? [r.id] : [])));
    const gone = before.filter((r) => !kept_.has(r.id)).map((r) => r.id);
    if (gone.length > 0) {
      await tx.update(passportRank).set({ status: 'withdrawn', withdrawnAt: now, withdrawnByUserId: p.user.id, updatedAt: now }).where(inArray(passportRank.id, gone));
    }
    const changed = added + edited + gone.length > 0;
    if (changed) {
      await writeAudit(tx, {
        action: 'person.ranks',
        actorUserId: p.user.id,
        actorRole: p.user.role,
        requestId: meta.requestId,
        ipHmac: meta.ipHmac,
        subjectType: 'person',
        subjectId: row.id,
        before: { ranks: before.length },
        after: { ranks: clean.length, added, edited, withdrawn: gone.length, archiveEditor: true },
      });
    }
    return { row, changed, ranks: await ranksOf(tx, row.id) };
  });
  if (outcome.changed) invalidatePublic([personTag(outcome.row.id)], 'procedure');
  return { personId: outcome.row.id, slug: outcome.row.slug, ranks: outcome.ranks, changed: outcome.changed };
}
