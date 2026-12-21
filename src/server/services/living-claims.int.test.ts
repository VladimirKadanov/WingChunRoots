// Owner decision 2026-12-21 (docs/adr/0099-living-claims.md), against a migrated throwaway database:
//   - an archive record entered as deceased becomes a living person's record nobody has claimed
//     (so the person can claim it) when its life status is set to "Living", with a recorded basis:
//     the person, their family, or (an administrator only) an administrator's discretion; its
//     years and era go, its links stay; the other way round it becomes a historical record again;
//   - an administrator establishes a death on the reason alone; an archivist still needs a file
//     or years that show it;
//   - a member with a profile of their own asks for a record to be joined to it; approved, the
//     record's links move to the profile, its address redirects there and it is removed;
//   - onboarding stops once when a claimable record carries the same name, until "This is someone
//     else" is ticked.
// Fictional data only (D20): demo- slugs, invented names, example.test addresses.

import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { startAuthTestDatabase, stopAuthTestDatabase } from '../auth/test-support';
import { getDb } from '../db';
import { livingRecordConsent, person, personClaim, personRedirect, teachingRelationship } from '../db/schema';
import type { TestDatabase } from '../db/testing';
import { onboard } from './account';
import { addArchiveLink, createArchiveLineage, createArchiveRecord } from './archive-editor';
import { grantConsents, REQUIRED_SIGN_UP_CONSENTS } from './consent';
import { getClaimOption, requestProfileClaim } from './profile-claims';
import { assignReviewCase, decideReviewCase, getReviewCase, updateArchiveRecord } from './review';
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
  archivist = await staff('living-claims-archivist', 'archivist');
  admin = await staff('living-claims-admin', 'admin');
});

afterAll(async () => {
  await stopAuthTestDatabase(testDb);
});

const nameOf = (word: string) => `Demo ${word} ${Math.random().toString(36).replace(/[^a-z]/g, '').slice(0, 6)}`;

async function fields(promise: Promise<unknown>): Promise<Record<string, string>> {
  return promise.then(
    () => ({}),
    (e: unknown) => (e as { fields?: Record<string, string> }).fields ?? {},
  );
}

async function code(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => 'OK',
    (e: unknown) => (e as { code?: string }).code ?? String(e),
  );
}

const rowOf = async (id: string) => {
  const [row] = await getDb()
    .select({ kind: person.kind, life: person.lifeStatus, stewardship: person.stewardship, birthYear: person.birthYear, deathYear: person.deathYear, era: person.eraText, deletedAt: person.deletedAt })
    .from(person)
    .where(eq(person.id, id));
  return row!;
};

/** A teacher the archive entered as deceased (as a name typed in a link), with a deceased student. */
async function teacherWithStudent(word: string) {
  const teacherName = nameOf(`${word} Teacher`);
  const teacher = await createArchiveRecord(archivist.principal, { primaryName: teacherName, lifeStatus: 'deceased', birthYear: 1940, deathYear: 2000, era: 'active 1970s', reason: 'A fictional register.', showPublicly: true }, meta);
  const student = await createArchiveRecord(archivist.principal, { primaryName: nameOf(`${word} Student`), lifeStatus: 'deceased', reason: 'A fictional register.', showPublicly: true }, meta);
  const line = await createArchiveLineage(archivist.principal, { name: nameOf(`${word} Lineage`), rootSlug: null, reason: 'A fictional lineage for the tests.' }, meta);
  await addArchiveLink(archivist.principal, { lineageId: line.id, teacherSlug: teacher.slug, studentSlug: student.slug, source: 'A fictional chronicle.', idempotencyKey: key() }, meta);
  return { teacher, teacherName, student };
}

const toLiving = (who: Awaited<ReturnType<typeof staff>>, record: { id: string }, name: string, basis: Record<string, unknown>) =>
  updateArchiveRecord(who.principal, { personId: record.id, primaryName: name, lifeStatus: 'living', reason: 'The person is alive (fictional).', evidenceIds: [], ...basis }, meta);

describe('archive.update: the life status decides the kind of record', () => {
  it('a deceased record becomes a living, unclaimed record with a basis, keeps its links, and can be claimed', async () => {
    const { teacher, teacherName, student } = await teacherWithStudent('Alive');

    // Without a basis, refused; an archivist may not use an administrator's discretion.
    expect(Object.keys(await fields(toLiving(admin, teacher, teacherName, {})))).toEqual(expect.arrayContaining(['consentBy', 'consentNote']));
    expect(Object.keys(await fields(toLiving(archivist, teacher, teacherName, { consentBy: 'admin', consentNote: 'Known to the archive (fictional).' })))).toEqual(['consentBy']);
    expect(await rowOf(teacher.id)).toMatchObject({ kind: 'historical', life: 'deceased', stewardship: 'platform' });

    const saved = await toLiving(admin, teacher, teacherName, { consentBy: 'admin', consentNote: 'Known to the archive to be alive (fictional).', birthYear: 1940, era: 'active 1970s' });
    expect(saved.changed).toBe(true);
    expect(saved.record.livingConsent).toMatchObject({ consentFrom: 'admin' });
    expect(await rowOf(teacher.id)).toMatchObject({ kind: 'living', life: 'living', stewardship: 'unclaimed', birthYear: null, deathYear: null, era: null });
    const [consent] = await getDb().select().from(livingRecordConsent).where(eq(livingRecordConsent.personId, teacher.id));
    expect(consent).toMatchObject({ consentFrom: 'admin', recordedByUserId: admin.account.id });
    // Still public (a recorded basis), with its link.
    const shown = await getDb().execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM v_public_person WHERE id = ${teacher.id}::uuid`);
    expect(shown.rows[0]!.n).toBe(1);
    const links = await getDb().select({ id: teachingRelationship.id }).from(teachingRelationship).where(and(eq(teachingRelationship.teacherPersonId, teacher.id), eq(teachingRelationship.studentPersonId, student.id), eq(teachingRelationship.status, 'verified')));
    expect(links).toHaveLength(1);

    // A newcomer can now ask to claim it.
    const newcomer = await member(`living-claims-newcomer-${Math.random().toString(36).slice(2, 8)}`);
    await getDb().delete(person).where(eq(person.id, newcomer.personId));
    await getDb().transaction((tx) => grantConsents(tx, newcomer.account.id, 'user', REQUIRED_SIGN_UP_CONSENTS, meta));
    expect(await getClaimOption(newcomer.principal, { slug: teacher.slug })).toMatchObject({ claimable: true, viewer: { refusal: null } });

    // And back: deceased again makes it a historical record the archive keeps.
    await updateArchiveRecord(admin.principal, { personId: teacher.id, primaryName: teacherName, lifeStatus: 'deceased', reason: 'Corrected again (fictional).', evidenceIds: [] }, meta);
    expect(await rowOf(teacher.id)).toMatchObject({ kind: 'historical', life: 'deceased', stewardship: 'platform' });
    expect((await getClaimOption(newcomer.principal, { slug: teacher.slug })).claimable).toBe(false);
  });

  it('an administrator establishes a death on the reason alone; an archivist needs a file or the years', async () => {
    const name = nameOf('Unknown');
    const made = await createArchiveRecord(archivist.principal, { primaryName: name, lifeStatus: 'unknown', reason: 'A fictional register.' }, meta);
    const edit = { personId: made.id, primaryName: name, lifeStatus: 'deceased' as const, reason: 'A fictional obituary.', evidenceIds: [] };
    expect(Object.keys(await fields(updateArchiveRecord(archivist.principal, edit, meta)))).toEqual(['evidenceIds']);
    expect((await updateArchiveRecord(admin.principal, edit, meta)).changed).toBe(true);
    expect(await rowOf(made.id)).toMatchObject({ life: 'deceased' });
  });
});

describe('claims.request with joinOwnProfile: a record joined to the member’s own profile', () => {
  it('approved, the record’s links move to the profile, its address redirects and it is removed', async () => {
    const { teacher, teacherName, student } = await teacherWithStudent('Joined');
    await toLiving(admin, teacher, teacherName, { consentBy: 'family', consentNote: 'The family agreed by letter (fictional).' });

    const own = await member(`living-claims-own-${Math.random().toString(36).slice(2, 8)}`);
    await getDb().transaction((tx) => grantConsents(tx, own.account.id, 'user', REQUIRED_SIGN_UP_CONSENTS, meta));
    const option = await getClaimOption(own.principal, { slug: teacher.slug });
    expect(option.viewer).toMatchObject({ ownProfile: true, canJoin: true });
    // A plain claim is still refused for an account with a profile of its own.
    expect(await code(requestProfileClaim(own.principal, { personId: teacher.id, note: 'It is me (fictional).', idempotencyKey: key() }, meta))).toBe('CONFLICT');

    const sent = await requestProfileClaim(own.principal, { personId: teacher.id, note: 'It is me; my school can confirm it (fictional).', joinOwnProfile: true, idempotencyKey: key() }, meta);
    const [row] = await getDb().select({ join: personClaim.joinOwnProfile }).from(personClaim).where(eq(personClaim.reviewCaseId, sent.caseId));
    expect(row?.join).toBe(true);
    const view = await getReviewCase(archivist.principal, { id: sent.caseId });
    expect(view.subject?.facts).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'Request' })]));

    await assignReviewCase(archivist.principal, { caseId: sent.caseId, assigneeId: archivist.account.id, idempotencyKey: key() }, meta);
    await decideReviewCase(archivist.principal, { caseId: sent.caseId, decision: 'verify', reason: null, idempotencyKey: key() }, meta);

    expect((await rowOf(teacher.id)).deletedAt).not.toBeNull();
    const moved = await getDb().select({ id: teachingRelationship.id }).from(teachingRelationship).where(and(eq(teachingRelationship.teacherPersonId, own.personId), eq(teachingRelationship.studentPersonId, student.id), eq(teachingRelationship.status, 'verified')));
    expect(moved).toHaveLength(1);
    const [redirect] = await getDb().select({ personId: personRedirect.personId }).from(personRedirect).where(eq(personRedirect.fromSlug, teacher.slug));
    expect(redirect?.personId).toBe(own.personId);
    const [claimRow] = await getDb().select({ status: personClaim.status }).from(personClaim).where(eq(personClaim.reviewCaseId, sent.caseId));
    expect(claimRow?.status).toBe('approved');
    // The member's own profile stays theirs.
    const [ownRow] = await getDb().select({ claimedBy: person.claimedByUserId, stewardship: person.stewardship }).from(person).where(eq(person.id, own.personId));
    expect(ownRow).toEqual({ claimedBy: own.account.id, stewardship: 'self' });
  });
});

describe('account.onboard: "Is this you?"', () => {
  it('stops once when a claimable record carries the name, and goes on with “This is someone else”', async () => {
    const { teacher, teacherName } = await teacherWithStudent('Twin');
    await toLiving(admin, teacher, teacherName, { consentBy: 'person', consentNote: 'Agreed in person (fictional).' });
    const newcomer = await member(`living-claims-twin-${Math.random().toString(36).slice(2, 8)}`);
    await getDb().delete(person).where(eq(person.id, newcomer.personId));
    await getDb().transaction((tx) => grantConsents(tx, newcomer.account.id, 'user', REQUIRED_SIGN_UP_CONSENTS, meta));

    const stopped = await fields(onboard(newcomer.principal, { primaryName: teacherName.toUpperCase() }, meta));
    expect(Object.keys(stopped)).toEqual(['notThem']);
    expect(stopped.notThem).toContain(`/people/${teacher.slug}`);
    const created = await onboard(newcomer.principal, { primaryName: teacherName, notThem: true }, meta);
    expect(created.id).not.toBe(teacher.id);
  });
});
