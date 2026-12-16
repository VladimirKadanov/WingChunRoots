// Tester feedback 2026-12-16 (docs/adr/0098-tester-feedback-1216.md), against a migrated throwaway
// database: a living archive record shown only with recorded consent, the "teacher not known" mark
// (set, cleared, refused once a teacher is on record, removed by a new link, on the public profile
// and in the connected lineage view), and the note when the same two people are linked in a second
// lineage. Fictional data only (D20): demo- slugs and invented names.

import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { startAuthTestDatabase, stopAuthTestDatabase } from '../auth/test-support';
import { getDb } from '../db';
import { livingRecordConsent, person, unknownTeacher } from '../db/schema';
import type { TestDatabase } from '../db/testing';
import { addArchiveLink, createArchiveLineage, createArchiveRecord, publishArchiveRecord } from './archive-editor';
import { mergeArchiveRecord } from './archive-merge';
import { archiveTeacherUnknown, setArchiveTeacherUnknown } from './archive-teacher-unknown';
import { lineageSubtree, personProfile, subtreeInput } from './lineage';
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
  archivist = await staff('t1216-archivist', 'archivist');
});

afterAll(async () => {
  await stopAuthTestDatabase(testDb);
});

const tagOf = (word: string) => `Demo ${word} ${Math.random().toString(36).replace(/[^a-z]/g, '').slice(0, 6)}`;

async function code(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => 'OK',
    (e: unknown) => (e as { code?: string }).code ?? String(e),
  );
}

async function fields(promise: Promise<unknown>): Promise<Record<string, string>> {
  return promise.then(
    () => ({}),
    (e: unknown) => (e as { fields?: Record<string, string> }).fields ?? {},
  );
}

async function isPublicPerson(id: string): Promise<boolean> {
  const result = await getDb().execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM v_public_person WHERE id = ${id}::uuid`);
  return result.rows[0]!.n === 1;
}

const deceased = (name: string) => createArchiveRecord(archivist.principal, { primaryName: name, lifeStatus: 'deceased', reason: 'A fictional register.', showPublicly: true }, meta);
const lineageOf = (name: string) => createArchiveLineage(archivist.principal, { name, rootSlug: null, reason: 'A fictional lineage for the tests.' }, meta);

describe('living archive records with recorded consent (ADR 0098)', () => {
  it('asks who agreed and how, refuses years, and shows the record only with the consent row', async () => {
    const tag = tagOf('Elder');
    expect(await fields(createArchiveRecord(archivist.principal, { primaryName: `${tag} One`, lifeStatus: 'living', reason: 'A fictional register.' }, meta))).toMatchObject({
      consentBy: expect.any(String),
      consentNote: expect.any(String),
    });
    expect(
      Object.keys(
        await fields(
          createArchiveRecord(archivist.principal, { primaryName: `${tag} One`, lifeStatus: 'living', birthYear: 1930, consentBy: 'person', consentNote: 'Agreed in person (fictional).', reason: 'A fictional register.' }, meta),
        ),
      ),
    ).toContain('birthYear');

    const elder = await createArchiveRecord(
      archivist.principal,
      { primaryName: `${tag} One`, lifeStatus: 'living', consentBy: 'family', consentNote: 'The family agreed by letter (fictional).', reason: 'A fictional register.', showPublicly: true },
      meta,
    );
    expect(elder.shown).toBe(true);
    expect(await isPublicPerson(elder.id)).toBe(true);
    const [row] = await getDb().select({ kind: person.kind, life: person.lifeStatus, stewardship: person.stewardship }).from(person).where(eq(person.id, elder.id));
    // Living and unclaimed: the person can still claim the record later.
    expect(row).toEqual({ kind: 'living', life: 'living', stewardship: 'unclaimed' });
    const [consent] = await getDb().select({ consentFrom: livingRecordConsent.consentFrom }).from(livingRecordConsent).where(eq(livingRecordConsent.personId, elder.id));
    expect(consent?.consentFrom).toBe('family');

    // Created hidden, it is published later from its page; the consent row is what allows it.
    const later = await createArchiveRecord(archivist.principal, { primaryName: `${tag} Two`, lifeStatus: 'living', consentBy: 'person', consentNote: 'Agreed on the phone (fictional).', reason: 'A fictional register.' }, meta);
    expect(await isPublicPerson(later.id)).toBe(false);
    expect(await publishArchiveRecord(archivist.principal, { personId: later.id, reason: 'A fictional reason.' }, meta)).toMatchObject({ changed: true });
    expect(await isPublicPerson(later.id)).toBe(true);
  });
});

describe('"teacher not known" (ADR 0098)', () => {
  it('needs a source, shows on the public profile and in the lineage view, and gives way to a teacher', async () => {
    const tag = tagOf('Unknown');
    const line = await lineageOf(`${tag} Line`);
    const lone = await deceased(`${tag} Lone`);
    const student = await deceased(`${tag} Student`);
    await addArchiveLink(archivist.principal, { lineageId: line.id, teacherSlug: lone.slug, studentSlug: student.slug, source: 'A fictional chronicle.', idempotencyKey: key() }, meta);

    expect(Object.keys(await fields(setArchiveTeacherUnknown(archivist.principal, { personId: lone.id, unknown: true, lineageId: line.id, source: '', publicSource: null }, meta)))).toContain('source');
    expect(await setArchiveTeacherUnknown(archivist.principal, { personId: lone.id, unknown: true, lineageId: line.id, source: 'A fictional register lists him as a teacher.', publicSource: 'A fictional register' }, meta)).toMatchObject({ changed: true, unknown: true });
    const view = await archiveTeacherUnknown(archivist.principal, { slug: lone.slug });
    expect(view.mark).toMatchObject({ lineageId: line.id, publicSource: 'A fictional register' });

    const profile = await personProfile(null, { slug: lone.slug }, meta);
    expect(profile.teacherUnknown).toEqual({ lineageId: line.id, source: 'A fictional register' });

    // The connected view of the lineage draws the person and their students.
    const graph = await lineageSubtree(null, subtreeInput.parse({ rootId: lone.id, lineageId: line.id, scope: 'connected', depth: 32 }), meta);
    const node = graph.nodes.find((n) => n.id === lone.id);
    expect(node?.teacherUnknown).toBe(true);
    expect(graph.nodes.map((n) => n.id)).toContain(student.id);

    // The mark is refused for someone with a teacher on record, and a new teacher link removes it.
    expect(await code(setArchiveTeacherUnknown(archivist.principal, { personId: student.id, unknown: true, lineageId: null, source: 'A fictional register.', publicSource: null }, meta))).toBe('CONFLICT');
    const elder = await deceased(`${tag} Elder`);
    await addArchiveLink(archivist.principal, { lineageId: line.id, teacherSlug: elder.slug, studentSlug: lone.slug, source: 'A fictional chronicle.', idempotencyKey: key() }, meta);
    expect(await getDb().select().from(unknownTeacher).where(eq(unknownTeacher.personId, lone.id))).toHaveLength(0);
    expect((await personProfile(null, { slug: lone.slug }, meta)).teacherUnknown ?? null).toBeNull();
  });

  it('is cleared from the record page and audited without the source', async () => {
    const tag = tagOf('Cleared');
    const lone = await deceased(`${tag} Lone`);
    await setArchiveTeacherUnknown(archivist.principal, { personId: lone.id, unknown: true, lineageId: null, source: `${tag} secret note`, publicSource: null }, meta);
    expect(await setArchiveTeacherUnknown(archivist.principal, { personId: lone.id, unknown: false, lineageId: null, source: '', publicSource: null }, meta)).toMatchObject({ changed: true, unknown: false });
    expect((await archiveTeacherUnknown(archivist.principal, { slug: lone.slug })).mark).toBeNull();
    const audits = await getDb().execute<{ action: string; after: unknown; reason: string | null }>(sql`SELECT action, after, reason FROM audit_log WHERE subject_id = ${lone.id} AND action = 'person.teacher_unknown'`);
    expect(audits.rows).toHaveLength(2);
    expect(JSON.stringify(audits.rows)).not.toContain('secret note');
  });
});

describe('merging a duplicate that carries the mark or a consent (ADR 0098)', () => {
  it('moves both to the kept record', async () => {
    const tag = tagOf('Merged');
    const duplicate = await createArchiveRecord(
      archivist.principal,
      { primaryName: `${tag} Elder`, lifeStatus: 'living', consentBy: 'person', consentNote: 'Agreed in person (fictional).', reason: 'A fictional register.' },
      meta,
    );
    await setArchiveTeacherUnknown(archivist.principal, { personId: duplicate.id, unknown: true, lineageId: null, source: 'A fictional register.', publicSource: null }, meta);
    const kept = await createArchiveRecord(archivist.principal, { primaryName: `${tag} Elder Kept`, lifeStatus: 'unknown', reason: 'A fictional register.' }, meta);
    await mergeArchiveRecord(archivist.principal, { fromSlug: duplicate.slug, intoSlug: kept.slug, reason: 'The same fictional person.' }, meta);
    expect(await getDb().select({ id: unknownTeacher.personId }).from(unknownTeacher).where(eq(unknownTeacher.personId, kept.id))).toHaveLength(1);
    expect(await getDb().select({ id: livingRecordConsent.personId }).from(livingRecordConsent).where(eq(livingRecordConsent.personId, kept.id))).toHaveLength(1);
  });
});

describe('the same two people in a second lineage (ADR 0098)', () => {
  it('is allowed, and the link says so', async () => {
    const tag = tagOf('Twice');
    const teacher = await deceased(`${tag} Teacher`);
    const student = await deceased(`${tag} Student`);
    const first = await lineageOf(`${tag} First`);
    const second = await lineageOf(`${tag} Second`);
    const link = (lineageId: string) => addArchiveLink(archivist.principal, { lineageId, teacherSlug: teacher.slug, studentSlug: student.slug, source: 'A fictional chronicle.', idempotencyKey: key() }, meta);
    expect((await link(first.id)).alsoInOtherLineage).toBe(false);
    expect((await link(second.id)).alsoInOtherLineage).toBe(true);
  });
});
