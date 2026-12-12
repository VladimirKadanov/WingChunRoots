// Parts of the system (owner decision 2026-12-12, docs/adr/0095-part-links.md), against a migrated
// throwaway database: two masters who each taught the other (the whole system one way, the long pole
// the other). The reverse whole-system link is still refused as a cycle and names "Part taught"; a
// part is kept apart from the lineage (no teaching_relationship row, no public edge, never in the
// tree), shown on both public profiles, replayed by its key, refused twice and with files, ended with
// a reason, moved by a merge, and audited with ids and lengths only. Fictional data only (D20).

import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { startAuthTestDatabase, stopAuthTestDatabase } from '../auth/test-support';
import { getDb } from '../db';
import { auditLog, partTeaching, teachingRelationship } from '../db/schema';
import type { TestDatabase } from '../db/testing';
import { addArchiveLink, createArchiveLineage, createArchiveRecord, getArchiveLineage } from './archive-editor';
import { mergeArchiveRecord } from './archive-merge';
import { archiveParts, endArchivePart, profileParts } from './archive-parts';
import { closesCycle } from './relationships';
import { key, meta, staff } from './relationships.test-support';

vi.mock('next/cache', () => ({
  cacheTag: () => undefined,
  cacheLife: () => undefined,
  revalidateTag: () => undefined,
  updateTag: () => undefined,
}));

let testDb: TestDatabase | undefined;
let archivist: Awaited<ReturnType<typeof staff>>;

beforeAll(async () => {
  testDb = await startAuthTestDatabase();
  archivist = await staff('parts-archivist', 'archivist');
});

afterAll(async () => {
  await stopAuthTestDatabase(testDb);
});

async function failure(promise: Promise<unknown>): Promise<{ code: string; fields: Record<string, string> }> {
  return promise.then(
    () => ({ code: 'OK', fields: {} }),
    (e: unknown) => ({ code: (e as { code?: string }).code ?? String(e), fields: (e as { fields?: Record<string, string> }).fields ?? {} }),
  );
}

const record = (name: string) => createArchiveRecord(archivist.principal, { primaryName: name, lifeStatus: 'deceased', allowDuplicate: true, reason: 'A fictional register.' }, meta);

async function edges(a: string, b: string): Promise<number> {
  const r = await getDb().execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM v_public_edge
     WHERE (teacher_person_id = ${a}::uuid AND student_person_id = ${b}::uuid) OR (teacher_person_id = ${b}::uuid AND student_person_id = ${a}::uuid)`);
  return r.rows[0]!.n;
}

describe('parts of the system (ADR 0095)', () => {
  it('records the long pole taught back between two masters, apart from the lineage', async () => {
    const elder = await record('Demo Parts Elder');
    const poleMaster = await record('Demo Parts Pole Master');
    const l = await createArchiveLineage(archivist.principal, { name: 'Demo Parts Lineage', rootSlug: elder.slug, reason: 'A fictional lineage.' }, meta);
    const base = { lineageId: l.id, source: 'A fictional chronicle, page 3.' };
    // The whole system: the elder taught the pole master.
    await addArchiveLink(archivist.principal, { ...base, teacherSlug: elder.slug, studentSlug: poleMaster.slug, idempotencyKey: key() }, meta);

    // The whole system back is still a cycle, and the refusal names the way out.
    const cycle = await failure(addArchiveLink(archivist.principal, { ...base, teacherSlug: poleMaster.slug, studentSlug: elder.slug, idempotencyKey: key() }, meta));
    expect(cycle.code).toBe('CONFLICT');
    expect(cycle.fields.studentSlug).toContain('Part taught');

    // The long pole back is a part: recorded, no lineage edge, no cycle.
    const idempotencyKey = key();
    const input = { ...base, teacherSlug: poleMaster.slug, studentSlug: elder.slug, taughtPart: '  Long   pole ', fromYear: 1870, toYear: 1875, certainty: 'traditional' as const, publicSource: 'the hall’s oral history', idempotencyKey };
    const added = await addArchiveLink(archivist.principal, input, meta);
    expect(added).toMatchObject({ part: true, replayed: false, shown: true });
    const [row] = await getDb().select().from(partTeaching).where(eq(partTeaching.id, added.relationshipId));
    expect(row).toMatchObject({ teacherPersonId: poleMaster.id, studentPersonId: elder.id, part: 'Long pole', fromYear: 1870, toYear: 1875, certainty: 'traditional', sourceNote: 'A fictional chronicle, page 3.', endedAt: null });
    expect(await getDb().select({ id: teachingRelationship.id }).from(teachingRelationship).where(eq(teachingRelationship.teacherPersonId, poleMaster.id))).toEqual([]);
    expect(await edges(elder.id, poleMaster.id)).toBe(1);
    expect(await closesCycle(getDb(), elder.id, poleMaster.id)).toBe(false);
    expect((await getArchiveLineage(archivist.principal, { slug: l.slug })).links).toHaveLength(1);

    // The same key again: the same part, nothing new. The same part again (any case): refused.
    expect(await addArchiveLink(archivist.principal, input, meta)).toMatchObject({ relationshipId: added.relationshipId, replayed: true, part: true });
    expect(await failure(addArchiveLink(archivist.principal, { ...input, taughtPart: 'LONG POLE', idempotencyKey: key() }, meta))).toMatchObject({ code: 'CONFLICT', fields: { taughtPart: expect.any(String) } });
    // A part is recorded on its source alone.
    expect(await failure(addArchiveLink(archivist.principal, { ...input, taughtPart: 'Butterfly knives', evidenceIds: ['00000000-0000-4000-8000-000000000001'], idempotencyKey: key() }, meta))).toMatchObject({
      code: 'BAD_REQUEST',
      fields: { evidenceIds: expect.any(String) },
    });

    // The record pages list it from both sides; the public profiles show it, never the staff source.
    expect((await archiveParts(archivist.principal, { slug: elder.slug })).parts).toMatchObject([{ role: 'learned', part: 'Long pole', other: { slug: poleMaster.slug }, endable: true }]);
    expect((await archiveParts(archivist.principal, { slug: poleMaster.slug })).parts).toMatchObject([{ role: 'taught', part: 'Long pole', other: { slug: elder.slug } }]);
    const elderPublic = await profileParts(null, { slug: elder.slug });
    expect(elderPublic).toEqual({
      learned: [{ id: added.relationshipId, part: 'Long pole', person: { slug: poleMaster.slug, displayName: 'Demo Parts Pole Master' }, fromYear: 1870, toYear: 1875, certainty: 'traditional', publicSource: 'the hall’s oral history' }],
      taught: [],
    });
    expect(JSON.stringify(elderPublic)).not.toContain('chronicle');
    expect((await profileParts(null, { slug: poleMaster.slug })).taught).toHaveLength(1);

    const [audit] = await getDb().select({ action: auditLog.action, after: auditLog.after }).from(auditLog).where(eq(auditLog.subjectId, added.relationshipId));
    expect(audit).toMatchObject({ action: 'person.part_add', after: { archiveEditor: true, part: { length: 9 }, source: { length: 30 } } });
    expect(JSON.stringify(audit!.after)).not.toMatch(/pole|chronicle/i);

    // Ending: a reason is required; then off both profiles, the row kept.
    expect(await failure(endArchivePart(archivist.principal, { id: added.relationshipId, reason: ' ' }, meta))).toMatchObject({ code: 'BAD_REQUEST', fields: { reason: expect.any(String) } });
    expect(await endArchivePart(archivist.principal, { id: added.relationshipId, reason: 'Entered on the wrong record.' }, meta)).toEqual({ id: added.relationshipId, changed: true });
    expect(await endArchivePart(archivist.principal, { id: added.relationshipId, reason: 'Again.' }, meta)).toEqual({ id: added.relationshipId, changed: false });
    expect(await profileParts(null, { slug: elder.slug })).toEqual({ learned: [], taught: [] });
    expect((await archiveParts(archivist.principal, { slug: elder.slug })).parts).toEqual([]);
    // Ended, the same part may be recorded again.
    expect(await addArchiveLink(archivist.principal, { ...input, idempotencyKey: key() }, meta)).toMatchObject({ part: true, replayed: false });
  });

  it('keeps the parts to the staff who keep the archive, and the public answer to public people', async () => {
    const moderator = await staff('parts-moderator', 'moderator');
    const hidden = await record('Demo Parts Hidden');
    expect(await failure(archiveParts(moderator.principal, { slug: hidden.slug }))).toMatchObject({ code: 'FORBIDDEN' });
    expect(await failure(archiveParts(null, { slug: hidden.slug }))).toMatchObject({ code: 'UNAUTHORIZED' });
    expect(await failure(endArchivePart(moderator.principal, { id: '00000000-0000-4000-8000-000000000002', reason: 'No.' }, meta))).toMatchObject({ code: 'FORBIDDEN' });
    expect(await failure(profileParts(null, { slug: hidden.slug }))).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('moves a part with a merge, and ends one between the two merged records', async () => {
    const teacher = await record('Demo Parts Merge Teacher');
    const copy = await record('Demo Parts Merge Copy');
    const kept = await record('Demo Parts Merge Kept');
    const l = await createArchiveLineage(archivist.principal, { name: 'Demo Parts Merge Lineage', rootSlug: null, reason: 'A fictional lineage.' }, meta);
    const part = (t: string, s: string, taughtPart: string) =>
      addArchiveLink(archivist.principal, { lineageId: l.id, teacherSlug: t, studentSlug: s, taughtPart, source: 'A fictional note.', idempotencyKey: key() }, meta);
    const moved = await part(teacher.slug, copy.slug, 'Wooden dummy');
    const between = await part(copy.slug, kept.slug, 'Butterfly knives');
    await mergeArchiveRecord(archivist.principal, { fromSlug: copy.slug, intoSlug: kept.slug, reason: 'The same fictional person, entered twice.' }, meta);
    const rows = await getDb().select().from(partTeaching).where(eq(partTeaching.teacherPersonId, teacher.id));
    expect(rows).toMatchObject([{ id: moved.relationshipId, studentPersonId: kept.id, endedAt: null }]);
    const [ended] = await getDb().select().from(partTeaching).where(eq(partTeaching.id, between.relationshipId));
    expect(ended).toMatchObject({ endReason: 'merge' });
    expect(ended!.endedAt).not.toBeNull();
  });
});
