// "Teacher not known" (tester feedback 2026-12-16, docs/adr/0098-tester-feedback-1216.md). The
// sources show some people practised Wing Chun without saying who taught them. The archive marks
// such a record with the source (required, staff only), an optional public source line and the
// lineage they are known in; the public profile says "the teacher is not known, as recorded" and
// the lineage view stands them at the top of that lineage's column, their students below them.
//
//   archiveEditor.teacherUnknown     the mark on a record, the lineages to choose from, and whether
//                                    this staff member may change it
//   archiveEditor.setTeacherUnknown  mark (or change) and clear
//
// Who: an archivist or an administrator with a verified second factor, for a record no account owns
// (archive-media.ts's rule): a member names their teachers themselves. A record that has a teacher
// on the record (an established link) is not marked; linking a teacher in the archive clears the mark
// (archive-editor.ts addLink). Audited with ids and lengths, never a source text.

import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import * as z from 'zod';

import { writeAudit } from '../audit';
import type { Principal } from '../auth/principal';
import { EXPLORE_START_TAG, invalidatePublic, lineageTag, personTag } from '../cache';
import { getDb } from '../db';
import { lineage, person, teachingRelationship, unknownTeacher } from '../db/schema';
import { PUBLIC_RELATIONSHIP_STATUSES, PUBLIC_SOURCE_MAX } from '../db/schema/common';
import { SLUG_PATTERN } from '../db/schema/persons';
import type { Executor } from '../entitlements/access';
import type { Transaction } from '../jobs/outbox';
import { requireArchiveEditor, SOURCE_MAX } from './archive-editor';
import type { RequestMeta } from './context';
import { ServiceError } from './errors';

const NO_RECORD = 'No such record.';
const MEMBER_RECORD = 'This is a member’s own record. Its owner names their teachers.';
const HAS_TEACHER = 'This person has a teacher on the record, so the teacher is known. End that link first if it is wrong.';
const CHECK = 'Check the highlighted fields.';
const NO_LINEAGE = 'Choose a lineage from the list, or leave it empty.';

const cleanText = (max: number) =>
  z
    .string()
    .max(max * 2)
    .nullish()
    .transform((s) => (s ?? '').normalize('NFC').replace(/\r\n?/g, '\n').trim() || null);

export const archiveTeacherUnknownInput = z.object({
  slug: z.string().min(1).max(120).regex(new RegExp(SLUG_PATTERN), { error: NO_RECORD }),
});

export const archiveSetTeacherUnknownInput = z.object({
  personId: z.uuid({ error: NO_RECORD }),
  /** True marks (or changes) the record; false clears the mark. */
  unknown: z.boolean(),
  lineageId: z
    .string()
    .nullish()
    .transform((s) => s || null)
    .pipe(z.uuid({ error: NO_LINEAGE }).nullable()),
  /** Required to mark: where the practice is recorded (a book and page, a photo, a newspaper). Staff only. */
  source: cleanText(SOURCE_MAX),
  /** Optional: a short public source line ("According to …"). */
  publicSource: cleanText(PUBLIC_SOURCE_MAX),
});

export interface TeacherUnknownView {
  personId: string;
  slug: string;
  editable: boolean;
  refusal: string | null;
  /** A teacher is on the record (an established link): the mark is not offered. */
  hasTeacher: boolean;
  mark: { lineageId: string | null; source: string; publicSource: string | null } | null;
  lineages: { id: string; name: string }[];
}

async function recordOf(db: Executor, where: ReturnType<typeof eq>, lock = false) {
  const query = db
    .select({ id: person.id, slug: person.slug, stewardship: person.stewardship, claimedBy: person.claimedByUserId })
    .from(person)
    .where(and(where, isNull(person.deletedAt)));
  const [row] = lock ? await query.for('update') : await query;
  return row ?? null;
}

const kept = (row: { stewardship: string; claimedBy: string | null }) => row.stewardship !== 'self' && row.claimedBy === null;

async function hasTeacher(db: Executor, personId: string): Promise<boolean> {
  const list = await db
    .select({ id: teachingRelationship.id })
    .from(teachingRelationship)
    .where(and(eq(teachingRelationship.studentPersonId, personId), inArray(teachingRelationship.status, [...PUBLIC_RELATIONSHIP_STATUSES])))
    .limit(1);
  return list.length > 0;
}

/** archiveEditor.teacherUnknown: the mark on a record, for the staff who keep it. */
export async function archiveTeacherUnknown(principal: Principal | null, raw: z.input<typeof archiveTeacherUnknownInput>): Promise<TeacherUnknownView> {
  requireArchiveEditor(principal);
  const parsed = archiveTeacherUnknownInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError('NOT_FOUND', NO_RECORD);
  const db = getDb();
  const row = await recordOf(db, eq(person.slug, parsed.data.slug));
  if (!row) throw new ServiceError('NOT_FOUND', NO_RECORD);
  const [mark] = await db
    .select({ lineageId: unknownTeacher.lineageId, source: unknownTeacher.sourceNote, publicSource: unknownTeacher.publicSource })
    .from(unknownTeacher)
    .where(eq(unknownTeacher.personId, row.id));
  const lineages = await db.select({ id: lineage.id, name: lineage.name }).from(lineage).where(isNull(lineage.deletedAt)).orderBy(asc(lineage.name), asc(lineage.id));
  return {
    personId: row.id,
    slug: row.slug,
    editable: kept(row),
    refusal: kept(row) ? null : MEMBER_RECORD,
    hasTeacher: await hasTeacher(db, row.id),
    mark: mark ?? null,
    lineages,
  };
}

/** archiveEditor.setTeacherUnknown: marks a record "teacher not known" (with the source), or clears it. */
export async function setArchiveTeacherUnknown(
  principal: Principal | null,
  raw: z.input<typeof archiveSetTeacherUnknownInput>,
  meta: RequestMeta,
): Promise<{ personId: string; slug: string; unknown: boolean; changed: boolean }> {
  const p = requireArchiveEditor(principal);
  const parsed = archiveSetTeacherUnknownInput.safeParse(raw);
  if (!parsed.success) {
    if (parsed.error.issues.some((i) => i.path[0] === 'personId')) throw new ServiceError('NOT_FOUND', NO_RECORD);
    const fields: Record<string, string> = {};
    for (const issue of parsed.error.issues) fields[String(issue.path[0] ?? 'form')] ??= issue.message;
    throw new ServiceError('BAD_REQUEST', CHECK, fields);
  }
  const input = parsed.data;
  const outcome = await getDb().transaction(async (tx) => {
    const row = await recordOf(tx, eq(person.id, input.personId), true);
    if (!row) throw new ServiceError('NOT_FOUND', NO_RECORD);
    if (!kept(row)) throw new ServiceError('FORBIDDEN', MEMBER_RECORD);
    const [before] = await tx.select().from(unknownTeacher).where(eq(unknownTeacher.personId, row.id)).for('update');
    if (!input.unknown) {
      if (!before) return { row, changed: false, lineages: [] as (string | null)[] };
      await tx.delete(unknownTeacher).where(eq(unknownTeacher.personId, row.id));
      await audit(tx, p, meta, row.id, { unknown: true, lineage: before.lineageId !== null }, { unknown: false });
      return { row, changed: true, lineages: [before.lineageId] };
    }
    const fields: Record<string, string> = {};
    if (!input.source) fields.source = 'Write the source: where the practice is recorded.';
    else if (input.source.length > SOURCE_MAX) fields.source = `Use at most ${SOURCE_MAX} characters.`;
    if (input.publicSource && input.publicSource.length > PUBLIC_SOURCE_MAX) fields.publicSource = `Use at most ${PUBLIC_SOURCE_MAX} characters.`;
    if (input.lineageId) {
      const [line] = await tx.select({ id: lineage.id }).from(lineage).where(and(eq(lineage.id, input.lineageId), isNull(lineage.deletedAt)));
      if (!line) fields.lineageId = NO_LINEAGE;
    }
    if (Object.keys(fields).length > 0) throw new ServiceError('BAD_REQUEST', CHECK, fields);
    if (await hasTeacher(tx, row.id)) throw new ServiceError('CONFLICT', HAS_TEACHER);
    const values = { lineageId: input.lineageId, sourceNote: input.source!, publicSource: input.publicSource };
    if (before && before.lineageId === values.lineageId && before.sourceNote === values.sourceNote && before.publicSource === values.publicSource) {
      return { row, changed: false, lineages: [] as (string | null)[] };
    }
    if (before) await tx.update(unknownTeacher).set({ ...values, updatedAt: new Date() }).where(eq(unknownTeacher.personId, row.id));
    else await tx.insert(unknownTeacher).values({ personId: row.id, ...values, createdByUserId: p.user.id });
    await audit(
      tx,
      p,
      meta,
      row.id,
      before ? { unknown: true, lineage: before.lineageId !== null } : { unknown: false },
      { unknown: true, lineage: values.lineageId !== null, source: { length: values.sourceNote.length }, publicSource: values.publicSource !== null },
    );
    return { row, changed: true, lineages: [before?.lineageId ?? null, values.lineageId] };
  });
  if (outcome.changed) {
    const lineageTags = [...new Set(outcome.lineages.filter((id): id is string => id !== null))].map(lineageTag);
    invalidatePublic([personTag(outcome.row.id), EXPLORE_START_TAG, ...lineageTags], 'procedure');
  }
  return { personId: outcome.row.id, slug: outcome.row.slug, unknown: input.unknown, changed: outcome.changed };
}

async function audit(tx: Transaction, p: ReturnType<typeof requireArchiveEditor>, meta: RequestMeta, personId: string, before: Record<string, unknown>, after: Record<string, unknown>) {
  await writeAudit(tx, {
    action: 'person.teacher_unknown',
    actorUserId: p.user.id,
    actorRole: p.user.role,
    requestId: meta.requestId,
    ipHmac: meta.ipHmac,
    subjectType: 'person',
    subjectId: personId,
    before,
    after: { ...after, archiveEditor: true },
  });
}
