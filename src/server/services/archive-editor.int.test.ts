// The archive editor (milestone M26, docs/adr/0034-archive-editor.md), against a migrated throwaway
// database: who may use it (an archivist or an administrator with a verified second factor), new
// lineages and historical records (private until a link is verified, found by every spelling in the
// staff search), verified links with their sources (the cycle, duplicate and member checks; both
// ends published where publication.ts allows; an unknown life status stays hidden), the lineage
// view, a lineage's root and name, ending a link entered by mistake, and the audit rows (ids and
// lengths, never a name or a source). Fictional data only (D20): demo- slugs and invented names.

import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { startAuthTestDatabase, stopAuthTestDatabase } from '../auth/test-support';
import { getDb } from '../db';
import { auditLog, lineage as lineageTable, person, personName, relationshipEvent, teachingRelationship, trainingPeriod } from '../db/schema';
import { plainImage } from '../storage/test-images';
import type { TestDatabase } from '../db/testing';
import {
  addArchiveLink,
  createArchiveLineage,
  createArchiveRecord,
  editArchiveLink,
  endArchiveLink,
  getArchiveLineage,
  listArchiveLineages,
  publishArchiveRecord,
  searchArchiveRecords,
  updateArchiveLineage,
} from './archive-editor';
import { addArchivePhoto, archiveMedia, setArchiveProfilePhoto, setArchiveVideos } from './archive-media';
import { getArchiveRecord, updateArchiveRecord } from './review';
import { profileVideos } from './videos';
import { key, member, meta, staff } from './relationships.test-support';

vi.mock('next/cache', () => ({
  cacheTag: () => undefined,
  cacheLife: () => undefined,
  revalidateTag: () => undefined,
  updateTag: () => undefined,
}));

let testDb: TestDatabase | undefined;
let archivist: Awaited<ReturnType<typeof staff>>;
let admin: Awaited<ReturnType<typeof staff>>;

beforeAll(async () => {
  testDb = await startAuthTestDatabase();
  archivist = await staff('m26-archivist', 'archivist');
  admin = await staff('m26-admin', 'admin');
});

afterAll(async () => {
  await stopAuthTestDatabase(testDb);
});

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

async function record(name: string, lifeStatus: 'deceased' | 'unknown' = 'deceased', who = archivist) {
  return createArchiveRecord(who.principal, { primaryName: name, lifeStatus, reason: 'A fictional register.' }, meta);
}

async function lineageOf(name: string, rootSlug: string | null = null) {
  return createArchiveLineage(archivist.principal, { name, rootSlug, reason: 'A fictional lineage for the tests.' }, meta);
}

async function isPublicPerson(id: string): Promise<boolean> {
  const result = await getDb().execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM v_public_person WHERE id = ${id}::uuid`);
  return result.rows[0]!.n === 1;
}

async function isPublicEdge(teacherId: string, studentId: string): Promise<boolean> {
  const result = await getDb().execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM v_public_edge WHERE teacher_person_id = ${teacherId}::uuid AND student_person_id = ${studentId}::uuid`);
  return result.rows[0]!.n === 1;
}

async function auditsOf(subjectId: string) {
  return getDb()
    .select({ action: auditLog.action, actor: auditLog.actorUserId, role: auditLog.actorRole, after: auditLog.after, reason: auditLog.reason, evidenceIds: auditLog.evidenceIds })
    .from(auditLog)
    .where(eq(auditLog.subjectId, subjectId))
    .orderBy(asc(auditLog.createdAt), asc(auditLog.id));
}

describe('who may use the archive editor', () => {
  it('an archivist and an administrator with the second factor; a moderator, a member and an unconfirmed session are refused', async () => {
    const moderator = await staff('m26-moderator', 'moderator');
    const unconfirmed = await staff('m26-admin-no2fa', 'admin', { unverified: true });
    const someone = await member('m26-member');
    expect(await code(listArchiveLineages(archivist.principal))).toBe('OK');
    expect(await code(listArchiveLineages(admin.principal))).toBe('OK');
    expect(await code(listArchiveLineages(moderator.principal))).toBe('FORBIDDEN');
    expect(await code(listArchiveLineages(someone.principal))).toBe('FORBIDDEN');
    expect(await code(listArchiveLineages(unconfirmed.principal))).toBe('SECOND_FACTOR_REQUIRED');
    expect(await code(listArchiveLineages(null))).toBe('UNAUTHORIZED');
    expect(await code(record('Demo Moderator Record', 'deceased', moderator))).toBe('FORBIDDEN');
  });

  it('an administrator edits an archival record too (the owner’s decision for M26)', async () => {
    const r = await record('Demo Admin Edited Record');
    const view = await getArchiveRecord(admin.principal, { slug: r.slug });
    expect(view.editable).toBe(true);
    const saved = await updateArchiveRecord(admin.principal, { personId: r.id, primaryName: 'Demo Admin Edited Record Two', lifeStatus: 'deceased', reason: 'A fictional correction.', evidenceIds: [] }, meta);
    expect(saved.changed).toBe(true);
    expect((await auditsOf(r.id)).map((a) => [a.action, a.role])).toEqual([
      ['person.create', 'archivist'],
      ['person.update', 'admin'],
    ]);
  });
});

describe('records', () => {
  it('a historical record kept by the platform, private, with every spelling, found by the staff search; the audit row names no name', async () => {
    const created = await createArchiveRecord(
      archivist.principal,
      {
        primaryName: 'Demo Archive Founder',
        originalName: '演示祖師',
        originalLang: 'zh-Hant',
        jyutping: 'jin2 si6 zou2 si1',
        pinyin: 'Yǎnshì Zǔshī',
        lifeStatus: 'deceased',
        bio: 'A fictional founder, invented for the tests.',
        reason: 'A fictional register, page 1.',
      },
      meta,
    );
    expect(created.slug).toMatch(/^demo-archive-founder-[0-9a-f]{8}$/);
    const [row] = await getDb().select().from(person).where(eq(person.id, created.id));
    expect(row).toMatchObject({ kind: 'historical', stewardship: 'platform', visibility: 'involved_only', lifeStatus: 'deceased', createdByUserId: archivist.account.id });
    const names = await getDb().select({ kind: personName.kind, lang: personName.lang, romanization: personName.romanization, isPrimary: personName.isPrimary }).from(personName).where(eq(personName.personId, created.id)).orderBy(asc(personName.sortOrder));
    expect(names).toEqual([
      { kind: 'name', lang: 'und-Latn', romanization: null, isPrimary: true },
      { kind: 'name', lang: 'zh-Hant', romanization: null, isPrimary: false },
      { kind: 'romanization', lang: 'yue-Latn', romanization: 'jyutping', isPrimary: false },
      { kind: 'romanization', lang: 'zh-Latn-pinyin', romanization: 'pinyin', isPrimary: false },
    ]);
    expect(await isPublicPerson(created.id)).toBe(false);
    for (const q of ['演示祖師', 'jin2 si6', 'archive founder', created.slug]) {
      expect((await searchArchiveRecords(archivist.principal, { q })).records.map((r) => r.id)).toContain(created.id);
    }
    expect((await searchArchiveRecords(archivist.principal, { q: 'x' })).records).toEqual([]);
    const [audit] = await auditsOf(created.id);
    expect(audit).toMatchObject({ action: 'person.create', actor: archivist.account.id, role: 'archivist', reason: 'A fictional register, page 1.' });
    expect(JSON.stringify(audit!.after)).not.toMatch(/Founder|演示|jin2|fictional founder/);
  });

  it('refuses a name not in Latin letters, a mismatched script, bad Jyutping, an overlong reason and a living status', async () => {
    const refused = await fields(createArchiveRecord(archivist.principal, { primaryName: '演示', originalName: 'Demo', originalLang: 'zh-Hant', jyutping: 'Not Jyutping!', lifeStatus: 'deceased', reason: 'x'.repeat(2001) }, meta));
    expect(Object.keys(refused).sort()).toEqual(['jyutping', 'originalName', 'primaryName', 'reason']);
    expect(await code(createArchiveRecord(archivist.principal, { primaryName: 'Demo Living', lifeStatus: 'living' as 'deceased', reason: 'A fictional register.' }, meta))).toBe('BAD_REQUEST');
  });

  // Walkthrough 2026-12-11 (owner decisions, ADR 0093).
  it('is created without a reason (the audit row says so), with other spellings and the years; the years are checked', async () => {
    const created = await createArchiveRecord(
      archivist.principal,
      { primaryName: 'Demo Years Elder', lifeStatus: 'deceased', aliases: ['Demo Yeers Elder', ' Demo  Years  Senior ', 'Demo Yeers Elder'], birthYear: '1801', deathYear: 1870, era: 'active 1830s' },
      meta,
    );
    const [row] = await getDb().select().from(person).where(eq(person.id, created.id));
    expect(row).toMatchObject({ birthYear: 1801, deathYear: 1870, eraText: 'active 1830s' });
    const names = await getDb().select({ kind: personName.kind, value: personName.value }).from(personName).where(eq(personName.personId, created.id)).orderBy(asc(personName.sortOrder));
    expect(names).toEqual([
      { kind: 'name', value: 'Demo Years Elder' },
      { kind: 'alias', value: 'Demo Yeers Elder' },
      { kind: 'alias', value: 'Demo Years Senior' },
    ]);
    expect((await searchArchiveRecords(archivist.principal, { q: 'yeers elder' })).records.map((r) => r.id)).toContain(created.id);
    const [audit] = await auditsOf(created.id);
    expect(audit).toMatchObject({ action: 'person.create', reason: 'New archive record.', after: { years: { birth: true, death: true } } });
    expect(JSON.stringify(audit!.after)).not.toMatch(/Yeers|1801|1870/);

    const base = { primaryName: 'Demo Years Refused', lifeStatus: 'deceased' as const };
    expect(await fields(createArchiveRecord(archivist.principal, { ...base, birthYear: 1900, deathYear: 1850 }, meta))).toEqual({ deathYear: expect.stringContaining('before the year of birth') });
    expect(Object.keys(await fields(createArchiveRecord(archivist.principal, { ...base, birthYear: 1200, deathYear: new Date().getUTCFullYear() + 1 }, meta))).sort()).toEqual(['birthYear', 'deathYear']);
    expect(await fields(createArchiveRecord(archivist.principal, { ...base, lifeStatus: 'unknown', deathYear: 1900 }, meta))).toEqual({ lifeStatus: expect.stringContaining('Deceased') });
    expect(await fields(createArchiveRecord(archivist.principal, { ...base, aliases: ['演示'] }, meta))).toEqual({ aliases: expect.stringContaining('Latin letters') });
    expect(await fields(createArchiveRecord(archivist.principal, { ...base, aliases: ['demo years refused'] }, meta))).toEqual({ aliases: expect.stringContaining('same as the name') });
  });

  it('every field of the create form is corrected on the record afterwards; an edit still needs its reason', async () => {
    const r = await record('Demo Corrected Elder');
    const edit = { personId: r.id, primaryName: 'Demo Corrected Elder', lifeStatus: 'deceased' as const, evidenceIds: [] };
    expect(await fields(updateArchiveRecord(archivist.principal, { ...edit, birthYear: 1820, reason: ' ' }, meta))).toEqual({ reason: expect.any(String) });
    const saved = await updateArchiveRecord(
      archivist.principal,
      { ...edit, jyutping: 'Jin2 si6', pinyin: 'Yǎnshì', aliases: ['Demo Korrected Elder'], birthYear: 1820, deathYear: 1890, era: 'active 1850s', reason: 'A fictional register, page 2.' },
      meta,
    );
    expect(saved.changed).toBe(true);
    expect(saved.record).toMatchObject({ jyutping: 'jin2 si6', pinyin: 'Yǎnshì', aliases: ['Demo Korrected Elder'], birthYear: 1820, deathYear: 1890, era: 'active 1850s' });
    expect((await searchArchiveRecords(archivist.principal, { q: 'korrected' })).records.map((x) => x.id)).toContain(r.id);
    expect((await searchArchiveRecords(archivist.principal, { q: 'jin2 si6' })).records.map((x) => x.id)).toContain(r.id);
    const audit = (await auditsOf(r.id)).at(-1)!;
    expect(audit.after).toMatchObject({ changed: { jyutping: true, pinyin: true, aliases: true, era: true, years: true, primaryName: false } });
    expect(JSON.stringify(audit.after)).not.toMatch(/Korrected|jin2|1820/);
    // The same values again write nothing; emptied fields are removed.
    const again = await updateArchiveRecord(archivist.principal, { ...edit, jyutping: 'jin2 si6', pinyin: 'Yǎnshì', aliases: ['Demo Korrected Elder'], birthYear: 1820, deathYear: 1890, era: 'active 1850s', reason: 'Nothing.' }, meta);
    expect(again.changed).toBe(false);
    // A caller that leaves the newer fields out (the edit as it was before ADR 0093) keeps them.
    const kept = await updateArchiveRecord(archivist.principal, { ...edit, primaryName: 'Demo Corrected Elder Two', reason: 'A fictional correction.' }, meta);
    expect(kept.record).toMatchObject({ jyutping: 'jin2 si6', pinyin: 'Yǎnshì', aliases: ['Demo Korrected Elder'], birthYear: 1820, deathYear: 1890, era: 'active 1850s' });
    const cleared = await updateArchiveRecord(
      archivist.principal,
      { ...edit, primaryName: 'Demo Corrected Elder Two', jyutping: null, pinyin: '', aliases: [], birthYear: null, deathYear: '', era: null, reason: 'A fictional correction.' },
      meta,
    );
    expect(cleared.record).toMatchObject({ jyutping: null, pinyin: null, aliases: [], birthYear: null, deathYear: null, era: null });
  });

  it('a record that a merge left with more other spellings than the form allows is still edited; the list only can’t grow', async () => {
    const r = await record('Demo Manynames Elder');
    const many = Array.from({ length: 8 }, (_, i) => `Demo Manynames Variant ${'abcdefgh'[i]}`);
    await getDb().insert(personName).values(many.map((value, i) => ({ personId: r.id, kind: 'alias' as const, value, script: 'Latn', lang: 'und-Latn', sortOrder: 10 + i })));
    const edit = { personId: r.id, primaryName: 'Demo Manynames Elder', lifeStatus: 'deceased' as const, evidenceIds: [], reason: 'A fictional correction.' };
    const saved = await updateArchiveRecord(archivist.principal, { ...edit, aliases: many, birthYear: 1830 }, meta);
    expect(saved.record).toMatchObject({ birthYear: 1830, aliases: many });
    expect(await fields(updateArchiveRecord(archivist.principal, { ...edit, aliases: [...many, 'Demo Manynames Variant i'] }, meta))).toEqual({ aliases: expect.stringContaining('at most') });
    const fewer = await updateArchiveRecord(archivist.principal, { ...edit, aliases: many.slice(0, 7) }, meta);
    expect(fewer.record.aliases).toHaveLength(7);
  });

  it('a record whose status is not known becomes deceased on the reason alone when its years show the death, and with a file otherwise', async () => {
    const r = await record('Demo Unknown Elder', 'unknown');
    const edit = { personId: r.id, primaryName: 'Demo Unknown Elder', lifeStatus: 'deceased' as const, evidenceIds: [], reason: 'A fictional register, page 3.' };
    const thisYear = new Date().getUTCFullYear();
    expect(await fields(updateArchiveRecord(archivist.principal, edit, meta))).toEqual({ evidenceIds: expect.stringContaining('old enough') });
    expect(await fields(updateArchiveRecord(archivist.principal, { ...edit, birthYear: thisYear - 80, deathYear: thisYear - 2 }, meta))).toEqual({ evidenceIds: expect.any(String) });
    const saved = await updateArchiveRecord(archivist.principal, { ...edit, birthYear: thisYear - 130 }, meta);
    expect(saved.record.lifeStatus).toBe('deceased');
    expect((await auditsOf(r.id)).at(-1)!.after).toMatchObject({ deathEstablished: true, byYears: true });
  });
});

describe('lineages', () => {
  it('creates a lineage with a slug from its name, refuses a taken name and a member’s record as the root, and audits the reason', async () => {
    const root = await record('Demo Lineage Root One');
    const created = await lineageOf('Demo Archive Lineage One', root.slug);
    expect(created.slug).toBe('demo-archive-lineage-one');
    expect(await fields(lineageOf('demo archive lineage one'))).toEqual({ name: expect.stringContaining('exists already') });
    const owner = await member('m26-lineage-root');
    expect(await fields(lineageOf('Demo Archive Lineage Member Root', owner.slug))).toEqual({ rootSlug: expect.stringContaining('member') });
    expect(await fields(lineageOf('Demo Archive Lineage Missing Root', 'demo-no-such-record'))).toEqual({ rootSlug: expect.stringContaining('No record') });
    expect(await fields(lineageOf('演示'))).toEqual({ name: 'Use Latin letters here.' });
    const [audit] = await auditsOf(created.id);
    expect(audit).toMatchObject({ action: 'lineage.create', role: 'archivist', reason: 'A fictional lineage for the tests.', after: { slug: created.slug, rootPersonId: root.id } });
    const view = await getArchiveLineage(archivist.principal, { slug: created.slug });
    expect(view).toMatchObject({ name: 'Demo Archive Lineage One', root: { id: root.id, shown: false }, listed: false, links: [] });
  });

  it('renames a lineage and changes its root; nothing changed writes nothing', async () => {
    const first = await record('Demo Rename Root One');
    const second = await record('Demo Rename Root Two');
    const l = await lineageOf('Demo Archive Lineage Rename', first.slug);
    const same = await updateArchiveLineage(archivist.principal, { lineageId: l.id, name: 'Demo Archive Lineage Rename', rootSlug: first.slug, reason: 'Nothing.' }, meta);
    expect(same).toEqual({ slug: l.slug, changed: false });
    const changed = await updateArchiveLineage(admin.principal, { lineageId: l.id, name: 'Demo Archive Lineage Renamed', description: 'A fictional description.', rootSlug: second.slug, reason: 'A fictional correction.' }, meta);
    expect(changed).toEqual({ slug: l.slug, changed: true });
    const view = await getArchiveLineage(archivist.principal, { slug: l.slug });
    expect(view).toMatchObject({ name: 'Demo Archive Lineage Renamed', description: 'A fictional description.', root: { id: second.id } });
    const audits = await auditsOf(l.id);
    expect(audits.map((a) => a.action)).toEqual(['lineage.create', 'lineage.update']);
    expect(audits[1]).toMatchObject({ role: 'admin', reason: 'A fictional correction.', after: { changed: { name: true, description: true, root: true }, rootPersonId: second.id } });
  });

  it('shows one lineage on the home page: choosing one takes the place of the other (P1-4)', async () => {
    const one = { ...(await lineageOf('Demo Archive Lineage Home One')), name: 'Demo Archive Lineage Home One' };
    const two = { ...(await lineageOf('Demo Archive Lineage Home Two')), name: 'Demo Archive Lineage Home Two' };
    const home = (l: { id: string; name: string }, featuredOnHome: boolean) => updateArchiveLineage(archivist.principal, { lineageId: l.id, name: l.name, featuredOnHome, reason: 'A fictional choice.' }, meta);
    expect(await home(one, true)).toMatchObject({ changed: true });
    expect((await getArchiveLineage(archivist.principal, { slug: one.slug })).featuredOnHome).toBe(true);
    expect(await home(two, true)).toMatchObject({ changed: true });
    expect((await getArchiveLineage(archivist.principal, { slug: one.slug })).featuredOnHome).toBe(false);
    expect((await getArchiveLineage(archivist.principal, { slug: two.slug })).featuredOnHome).toBe(true);
    expect(await home(two, true)).toMatchObject({ changed: false });
    // Leaving the box out changes nothing.
    expect(await updateArchiveLineage(archivist.principal, { lineageId: two.id, name: two.name, reason: 'Nothing.' }, meta)).toMatchObject({ changed: false });
    expect(await home(two, false)).toMatchObject({ changed: true });
  });
});

describe('links', () => {
  it('records a verified link with its source and years; both records become public; the explorer lists the lineage; a second call with the key changes nothing', async () => {
    const teacher = await record('Demo Link Teacher');
    const student = await record('Demo Link Student');
    const l = await lineageOf('Demo Archive Lineage Links', teacher.slug);
    const idempotencyKey = key();
    const input = { lineageId: l.id, teacherSlug: teacher.slug, studentSlug: student.slug, fromYear: 1850, toYear: '1862', source: 'A fictional chronicle, page 12.', idempotencyKey };
    const added = await addArchiveLink(archivist.principal, input, meta);
    expect(added).toMatchObject({ shown: true, replayed: false });
    const [rel] = await getDb().select().from(teachingRelationship).where(eq(teachingRelationship.id, added.relationshipId));
    expect(rel).toMatchObject({ status: 'verified', visibility: 'public', verificationPath: 'committee_review', sourceNote: 'A fictional chronicle, page 12.', confirmedByUserId: archivist.account.id, isDisplayPrimary: true });
    const periods = await getDb().select().from(trainingPeriod).where(eq(trainingPeriod.relationshipId, added.relationshipId));
    expect(periods).toMatchObject([{ startsOn: '1850-01-01', endsOn: '1862-01-01', precision: 'year', ongoing: false }]);
    expect(await isPublicPerson(teacher.id)).toBe(true);
    expect(await isPublicPerson(student.id)).toBe(true);
    expect(await isPublicEdge(teacher.id, student.id)).toBe(true);
    const events = await getDb().select({ from: relationshipEvent.fromStatus, to: relationshipEvent.toStatus, role: relationshipEvent.actorRole, reason: relationshipEvent.reason }).from(relationshipEvent).where(eq(relationshipEvent.relationshipId, added.relationshipId));
    expect(events).toEqual([{ from: null, to: 'verified', role: 'archivist', reason: 'archive' }]);
    const [audit] = await auditsOf(added.relationshipId);
    expect(audit).toMatchObject({ action: 'relationship.verify', after: { archiveEditor: true, years: { from: 1850, to: 1862 }, source: { length: 31 }, shown: true } });
    expect(JSON.stringify(audit!.after)).not.toContain('chronicle');

    const again = await addArchiveLink(archivist.principal, input, meta);
    expect(again).toMatchObject({ relationshipId: added.relationshipId, replayed: true });
    expect(await code(addArchiveLink(archivist.principal, { ...input, idempotencyKey: key() }, meta))).toBe('CONFLICT');

    const view = await getArchiveLineage(archivist.principal, { slug: l.slug });
    expect(view.listed).toBe(true);
    expect(view.links).toMatchObject([{ id: added.relationshipId, status: 'verified', shown: true, fromYear: 1850, toYear: 1862, source: 'A fictional chronicle, page 12.', endable: true }]);
    const listed = (await listArchiveLineages(archivist.principal)).lineages.find((x) => x.id === l.id);
    expect(listed).toMatchObject({ links: 1, listed: true, root: { id: teacher.id, shown: true } });
  });

  it('keeps how sure the record is, the public source line and the era; the public views show them and never the staff source (P1-3)', async () => {
    const created = await createArchiveRecord(archivist.principal, { primaryName: 'Demo Era Teacher', lifeStatus: 'deceased', era: 'active 1850s to 1880s', reason: 'A fictional register.' }, meta);
    const student = await record('Demo Era Student');
    const l = await lineageOf('Demo Archive Lineage Certainty');
    const added = await addArchiveLink(
      archivist.principal,
      { lineageId: l.id, teacherSlug: created.slug, studentSlug: student.slug, source: 'A fictional staff note.', certainty: 'traditional', publicSource: 'the fictional hall chronicle', idempotencyKey: key() },
      meta,
    );
    const edge = await getDb().execute<{ certainty: string; public_source: string }>(sql`SELECT * FROM v_public_edge WHERE id = ${added.relationshipId}::uuid`);
    expect(edge.rows[0]).toMatchObject({ certainty: 'traditional', public_source: 'the fictional hall chronicle' });
    expect(JSON.stringify(edge.rows[0])).not.toContain('staff note');
    const shown = await getDb().execute<{ era_text: string }>(sql`SELECT era_text FROM v_public_person WHERE id = ${created.id}::uuid`);
    expect(shown.rows[0]).toEqual({ era_text: 'active 1850s to 1880s' });
    // Editing changes the certainty; a missing certainty is "documented".
    expect(await addArchiveLink(archivist.principal, { lineageId: l.id, teacherSlug: created.slug, studentSlug: (await record('Demo Era Second')).slug, source: 'A fictional note.', idempotencyKey: key() }, meta)).toMatchObject({ shown: true });
    const edited = await editArchiveLink(archivist.principal, { relationshipId: added.relationshipId, fromYear: null, toYear: null, source: 'A fictional staff note.', certainty: 'disputed', publicSource: null, reason: 'A fictional correction.' }, meta);
    expect(edited.changed).toBe(true);
    const [rel] = await getDb().select({ certainty: teachingRelationship.certainty, publicSource: teachingRelationship.publicSource }).from(teachingRelationship).where(eq(teachingRelationship.id, added.relationshipId));
    expect(rel).toEqual({ certainty: 'disputed', publicSource: null });
    expect(await fields(addArchiveLink(archivist.principal, { lineageId: l.id, teacherSlug: created.slug, studentSlug: student.slug, source: 'x', certainty: 'rumour' as 'documented', idempotencyKey: key() }, meta))).toHaveProperty('certainty');
  });

  it('a record whose life status is unknown stays hidden, and so does the link, until a death is established', async () => {
    const teacher = await record('Demo Unknown Teacher', 'unknown');
    const student = await record('Demo Unknown Student');
    const l = await lineageOf('Demo Archive Lineage Unknown');
    const added = await addArchiveLink(archivist.principal, { lineageId: l.id, teacherSlug: teacher.slug, studentSlug: student.slug, source: 'A fictional letter.', idempotencyKey: key() }, meta);
    expect(added.shown).toBe(false);
    expect(await isPublicPerson(teacher.id)).toBe(false);
    expect(await isPublicEdge(teacher.id, student.id)).toBe(false);
    const periods = await getDb().select({ precision: trainingPeriod.precision, startsOn: trainingPeriod.startsOn }).from(trainingPeriod).where(eq(trainingPeriod.relationshipId, added.relationshipId));
    expect(periods).toEqual([{ precision: 'unknown', startsOn: null }]);
  });

  // Walkthrough 2026-12-11 (ADR 0093).
  it('a name with no record yet gets one with the link when the editor asks; never for an address, a second namesake or another script', async () => {
    const teacher = await record('Demo Oneshot Teacher');
    const l = await lineageOf('Demo Archive Lineage Oneshot');
    const base = { lineageId: l.id, teacherSlug: teacher.slug, source: 'A fictional note.' };
    expect(await fields(addArchiveLink(archivist.principal, { ...base, studentSlug: 'Demo Oneshot Pupil', idempotencyKey: key() }, meta))).toEqual({ studentSlug: expect.stringContaining('tick “Create the record') });
    expect(await fields(addArchiveLink(archivist.principal, { ...base, studentSlug: '演示', createMissing: true, idempotencyKey: key() }, meta))).toEqual({ studentSlug: expect.stringContaining('Latin letters') });
    const added = await addArchiveLink(archivist.principal, { ...base, studentSlug: ' Demo  Oneshot Pupil ', createMissing: true, idempotencyKey: key() }, meta);
    expect(added.created).toHaveLength(1);
    expect(added.created[0]).toMatch(/^demo-oneshot-pupil-[0-9a-f]{8}$/);
    const [made] = await getDb().select().from(person).where(eq(person.slug, added.created[0]!));
    expect(made).toMatchObject({ kind: 'historical', lifeStatus: 'deceased', stewardship: 'platform' });
    expect((await auditsOf(made!.id))[0]).toMatchObject({ action: 'person.create', reason: 'New archive record, created with its first link.', after: { withLink: true } });
    // The name is on record now: the same form finds it and creates nothing.
    const other = await record('Demo Oneshot Other');
    const again = await addArchiveLink(archivist.principal, { ...base, teacherSlug: 'demo oneshot pupil', studentSlug: other.slug, createMissing: true, idempotencyKey: key() }, meta);
    expect(again.created).toEqual([]);
    // A refused link creates nothing.
    const before = (await getDb().select({ id: person.id }).from(person)).length;
    expect(await fields(addArchiveLink(archivist.principal, { ...base, studentSlug: 'Demo Oneshot Never', fromYear: 1200, createMissing: true, idempotencyKey: key() }, meta))).toEqual({ fromYear: expect.any(String) });
    // What reads as an address is a mistyped address, never a new name.
    for (const typed of ['demo-oneshot-typo', 'https://example.test/people/demo-oneshot-typo']) {
      expect(await fields(addArchiveLink(archivist.principal, { ...base, studentSlug: typed, createMissing: true, idempotencyKey: key() }, meta))).toEqual({ studentSlug: expect.stringContaining('record address') });
    }
    expect((await getDb().select({ id: person.id }).from(person)).length).toBe(before);
  });

  it('a second record with a name on record is refused with the first one’s address, until the editor says it is another person', async () => {
    const first = await record('Demo Namesake Elder');
    const refused = await fields(createArchiveRecord(archivist.principal, { primaryName: 'demo namesake elder', lifeStatus: 'deceased' }, meta));
    expect(refused).toEqual({ allowDuplicate: expect.stringContaining(first.slug) });
    const second = await createArchiveRecord(archivist.principal, { primaryName: 'Demo Namesake Elder', lifeStatus: 'deceased', allowDuplicate: true }, meta);
    expect(second.slug).not.toBe(first.slug);
  });

  it('refuses a member’s own record, a cycle, the same person twice, a missing source and years out of range', async () => {
    const a = await record('Demo Cycle Alpha');
    const b = await record('Demo Cycle Beta');
    const l = await lineageOf('Demo Archive Lineage Cycle');
    await addArchiveLink(archivist.principal, { lineageId: l.id, teacherSlug: a.slug, studentSlug: b.slug, source: 'A fictional note.', idempotencyKey: key() }, meta);
    expect(await fields(addArchiveLink(archivist.principal, { lineageId: l.id, teacherSlug: b.slug, studentSlug: a.slug, source: 'A fictional note.', idempotencyKey: key() }, meta))).toEqual({ studentSlug: expect.stringContaining('cycle') });
    const owner = await member('m26-link-member');
    expect(await fields(addArchiveLink(archivist.principal, { lineageId: l.id, teacherSlug: a.slug, studentSlug: owner.slug, source: 'A fictional note.', idempotencyKey: key() }, meta))).toEqual({ studentSlug: expect.stringContaining('member') });
    expect(Object.keys(await fields(addArchiveLink(archivist.principal, { lineageId: l.id, teacherSlug: a.slug, studentSlug: a.slug, fromYear: 1500, toYear: 1400, source: ' ', idempotencyKey: key() }, meta))).sort()).toEqual([
      'fromYear',
      'source',
      'studentSlug',
      'toYear',
    ]);
    expect(await fields(addArchiveLink(archivist.principal, { lineageId: l.id, teacherSlug: a.slug, studentSlug: b.slug, toYear: 1900, source: 'A fictional note.', idempotencyKey: key() }, meta))).toEqual({ fromYear: expect.any(String) });
  });

  it('ends a link entered by mistake: revoked, off the public edges, with its event and reason; never twice', async () => {
    const teacher = await record('Demo End Teacher');
    const student = await record('Demo End Student');
    const l = await lineageOf('Demo Archive Lineage End');
    const added = await addArchiveLink(archivist.principal, { lineageId: l.id, teacherSlug: teacher.slug, studentSlug: student.slug, source: 'A fictional mistake.', idempotencyKey: key() }, meta);
    expect(await fields(endArchiveLink(archivist.principal, { relationshipId: added.relationshipId, reason: ' ', idempotencyKey: key() }, meta))).toEqual({ reason: expect.any(String) });
    const endKey = key();
    await endArchiveLink(admin.principal, { relationshipId: added.relationshipId, reason: 'Entered in the wrong lineage.', idempotencyKey: endKey }, meta);
    expect(await endArchiveLink(admin.principal, { relationshipId: added.relationshipId, reason: 'Entered in the wrong lineage.', idempotencyKey: endKey }, meta)).toEqual({ replayed: true });
    const [rel] = await getDb().select({ status: teachingRelationship.status, isDisplayPrimary: teachingRelationship.isDisplayPrimary }).from(teachingRelationship).where(eq(teachingRelationship.id, added.relationshipId));
    expect(rel).toEqual({ status: 'revoked', isDisplayPrimary: false });
    expect(await isPublicEdge(teacher.id, student.id)).toBe(false);
    expect(await code(endArchiveLink(admin.principal, { relationshipId: added.relationshipId, reason: 'Again.', idempotencyKey: key() }, meta))).toBe('CONFLICT');
    const audits = await getDb().select({ action: auditLog.action, reason: auditLog.reason }).from(auditLog).where(and(eq(auditLog.subjectId, added.relationshipId), eq(auditLog.action, 'relationship.revoke')));
    expect(audits).toEqual([{ action: 'relationship.revoke', reason: 'Entered in the wrong lineage.' }]);
    const view = await getArchiveLineage(archivist.principal, { slug: l.slug });
    expect(view.links).toMatchObject([{ status: 'revoked', shown: false, endable: false }]);
    // The same link may be recorded again in the right form.
    expect(await code(addArchiveLink(archivist.principal, { lineageId: l.id, teacherSlug: teacher.slug, studentSlug: student.slug, source: 'A fictional correction.', idempotencyKey: key() }, meta))).toBe('OK');
  });
});

// Owner feedback 2026-12-11 (docs/adr/0092-archive-records-public.md): on a clean archive the editor
// typed names, not addresses; a lineage without a root never reached the explorer; a historical
// record stayed hidden until a link; and a record without an owner could have no photo or video.
describe('names, roots, showing a record, its photos and videos (ADR 0092)', () => {
  it('a link and a root are named by any spelling of the name; two records with the name ask for the address', async () => {
    const tag = `Demo Named ${Math.random().toString(36).replace(/[^a-z]/g, '').slice(0, 6)}`;
    const teacher = await createArchiveRecord(archivist.principal, { primaryName: `${tag} Teacher`, originalName: '葉測試', originalLang: 'zh-Hant', lifeStatus: 'deceased', reason: 'A fictional register.' }, meta);
    const student = await record(`${tag} Student`);
    const line = await lineageOf(`${tag} Line`, `${tag.toLowerCase()} teacher`);
    const [root] = await getDb().select({ root: lineageTable.rootPersonId }).from(lineageTable).where(eq(lineageTable.id, line.id));
    expect(root?.root).toBe(teacher.id);
    // The name in its own script and a pasted profile address work too.
    const link = await addArchiveLink(archivist.principal, { lineageId: line.id, teacherSlug: '葉測試', studentSlug: `https://example.test/people/${student.slug}`, source: 'A fictional chronicle.', idempotencyKey: key() }, meta);
    expect(link.shown).toBe(true);
    await record(`${tag} Twin`);
    // ADR 0093: a second record with a name on record is made on the editor's word.
    await createArchiveRecord(archivist.principal, { primaryName: `${tag} Twin`, lifeStatus: 'deceased', allowDuplicate: true }, meta);
    const third = await record(`${tag} Third`);
    expect(await fields(addArchiveLink(archivist.principal, { lineageId: line.id, teacherSlug: `${tag} Twin`, studentSlug: third.slug, source: 'A fictional chronicle.', idempotencyKey: key() }, meta))).toEqual({
      teacherSlug: 'More than one record has this name. Enter the address of the one you mean: People & records shows it under the name.',
    });
    expect(await fields(addArchiveLink(archivist.principal, { lineageId: line.id, teacherSlug: `${tag} Nobody`, studentSlug: third.slug, source: 'A fictional chronicle.', idempotencyKey: key() }, meta))).toEqual({
      // ADR 0093: the link form can create the record itself, and says how.
      teacherSlug: 'No record has this name or address. Check the spelling; for a new name, tick “Create the record when a name is not in the archive yet” below.',
    });
  });

  it('a lineage without a root takes the earliest teacher of its links; a teacher entered above the root becomes the root', async () => {
    const tag = `Demo Rooted ${Math.random().toString(36).replace(/[^a-z]/g, '').slice(0, 6)}`;
    const top = await record(`${tag} Top`);
    const middle = await record(`${tag} Middle`);
    const bottom = await record(`${tag} Bottom`);
    const line = await lineageOf(`${tag} Line`);
    const rootOf = async () => (await getDb().select({ root: lineageTable.rootPersonId }).from(lineageTable).where(eq(lineageTable.id, line.id)))[0]?.root;
    await addArchiveLink(archivist.principal, { lineageId: line.id, teacherSlug: middle.slug, studentSlug: bottom.slug, source: 'A fictional chronicle.', idempotencyKey: key() }, meta);
    expect(await rootOf()).toBe(middle.id);
    await addArchiveLink(archivist.principal, { lineageId: line.id, teacherSlug: top.slug, studentSlug: middle.slug, source: 'A fictional chronicle.', idempotencyKey: key() }, meta);
    expect(await rootOf()).toBe(top.id);
    const audits = (await auditsOf(line.id)).filter((a) => a.action === 'lineage.update');
    expect(audits).toHaveLength(2);
    expect(JSON.stringify(audits)).not.toContain(tag);
  });

  it('a deceased record is shown before its links, at creation or from its page; "not known" and a member’s record are refused', async () => {
    const shownAtOnce = await createArchiveRecord(archivist.principal, { primaryName: 'Demo Shown At Once', lifeStatus: 'deceased', reason: 'A fictional register.', showPublicly: true }, meta);
    expect(shownAtOnce.shown).toBe(true);
    expect(await isPublicPerson(shownAtOnce.id)).toBe(true);
    const unknownTicked = await createArchiveRecord(archivist.principal, { primaryName: 'Demo Unknown Ticked', lifeStatus: 'unknown', reason: 'A fictional register.', showPublicly: true }, meta);
    expect(unknownTicked.shown).toBe(false);
    expect(await isPublicPerson(unknownTicked.id)).toBe(false);

    const later = await record('Demo Shown Later');
    expect(await isPublicPerson(later.id)).toBe(false);
    expect(await publishArchiveRecord(admin.principal, { personId: later.id, reason: 'A fictional reason.' }, meta)).toMatchObject({ changed: true });
    expect(await isPublicPerson(later.id)).toBe(true);
    expect(await publishArchiveRecord(admin.principal, { personId: later.id }, meta)).toMatchObject({ changed: false });
    expect((await auditsOf(later.id)).map((a) => a.action)).toEqual(['person.create', 'person.publish']);

    expect(await code(publishArchiveRecord(archivist.principal, { personId: unknownTicked.id }, meta))).toBe('BAD_REQUEST');
    const someone = await member('m26-publish-member');
    expect(await code(publishArchiveRecord(archivist.principal, { personId: someone.personId! }, meta))).toBe('FORBIDDEN');
    const moderator = await staff('m26-publish-moderator', 'moderator');
    expect(await code(publishArchiveRecord(moderator.principal, { personId: later.id }, meta))).toBe('FORBIDDEN');
  });

  it('staff give a record without an owner photos and videos, which its public profile shows with no plan; a member’s record is refused', async () => {
    const r = await createArchiveRecord(archivist.principal, { primaryName: 'Demo Pictured Record', lifeStatus: 'deceased', reason: 'A fictional register.', showPublicly: true }, meta);
    const photo = async () => new File([new Uint8Array(await plainImage('png', 160, 120))], 'demo.png', { type: 'image/png' });
    const first = await addArchivePhoto(archivist.principal, { personId: r.id, file: await photo(), caption: 'Demo caption' }, meta);
    const second = await addArchivePhoto(admin.principal, { personId: r.id, file: await photo() }, meta);
    expect(first.photo.isProfile).toBe(true);
    expect(second.photo.isProfile).toBe(false);
    expect(await setArchiveProfilePhoto(archivist.principal, { personId: r.id, photoId: second.photo.id }, meta)).toMatchObject({ changed: true });
    const media = await archiveMedia(archivist.principal, { slug: r.slug });
    expect(media.photos.map((p) => [p.id, p.isProfile])).toEqual([
      [first.photo.id, false],
      [second.photo.id, true],
    ]);
    // ADR 0102: the visible part of the current profile photo, chosen again.
    expect(await setArchiveProfilePhoto(archivist.principal, { personId: r.id, photoId: second.photo.id }, meta)).toMatchObject({ changed: false });
    const part = { x: 0.25, y: 0, size: 1 };
    expect(await setArchiveProfilePhoto(archivist.principal, { personId: r.id, photoId: second.photo.id, crop: part }, meta)).toMatchObject({ changed: true });
    expect((await archiveMedia(archivist.principal, { slug: r.slug })).photos[1]).toMatchObject({ isProfile: true, crop: part });
    await setArchiveVideos(archivist.principal, { personId: r.id, videos: [{ title: 'Demo form', url: 'https://vimeo.com/123456789' }] }, meta);
    expect((await profileVideos(null, { slug: r.slug })).videos).toHaveLength(1);
    expect(await code(setArchiveVideos(archivist.principal, { personId: r.id, videos: [{ title: 'Demo', url: 'https://example.test/x' }] }, meta))).toBe('BAD_REQUEST');

    const someone = await member('m26-media-member');
    expect(await code(addArchivePhoto(archivist.principal, { personId: someone.personId!, file: await photo() }, meta))).toBe('FORBIDDEN');
    expect(await code(setArchiveVideos(archivist.principal, { personId: someone.personId!, videos: [] }, meta))).toBe('FORBIDDEN');
    expect(await code(setArchiveProfilePhoto(archivist.principal, { personId: someone.personId!, photoId: second.photo.id, crop: part }, meta))).toBe('FORBIDDEN');
    const elsewhere = await createArchiveRecord(archivist.principal, { primaryName: 'Demo Other Pictured Record', lifeStatus: 'deceased', reason: 'A fictional register.' }, meta);
    expect(await code(setArchiveProfilePhoto(archivist.principal, { personId: elsewhere.id, photoId: second.photo.id, crop: part }, meta))).toBe('NOT_FOUND');
    const moderator = await staff('m26-media-moderator', 'moderator');
    expect(await code(archiveMedia(moderator.principal, { slug: r.slug }))).toBe('FORBIDDEN');
    // The audit rows carry ids and counts, never the caption or the video's title.
    const text = JSON.stringify(await auditsOf(r.id));
    expect(text).not.toContain('Demo caption');
    expect(text).not.toContain('Demo form');
  });

  it('an archive biography takes 20,000 characters', async () => {
    const long = 'Demo history. '.repeat(1400).slice(0, 19_000);
    const r = await createArchiveRecord(archivist.principal, { primaryName: 'Demo Long Biography', lifeStatus: 'deceased', bio: long, reason: 'A fictional register.' }, meta);
    expect(r.slug).toMatch(/^demo-long-biography-/);
    expect(await code(createArchiveRecord(archivist.principal, { primaryName: 'Demo Too Long Biography', lifeStatus: 'deceased', bio: 'x'.repeat(20_001), reason: 'A fictional register.' }, meta))).toBe('BAD_REQUEST');
  });
});
