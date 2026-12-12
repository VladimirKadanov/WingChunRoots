// Ranks of a record kept by the archive (tester feedback 2026-12-12, docs/adr/0094-archive-ranks.md),
// against a migrated throwaway database: who may set them (an archivist or an administrator with a
// verified second factor, a record without an owner only), adding, changing and withdrawing through
// one list, the field checks, the public passport (every rank of a record without an account, the
// description, "Recorded by the archive"), a teacher's rank left alone, and the audit rows (counts,
// never a rank or a description). Fictional data only (D20): demo- slugs and invented names.

import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { startAuthTestDatabase, stopAuthTestDatabase } from '../auth/test-support';
import { getDb } from '../db';
import { auditLog, passportRank } from '../db/schema';
import type { TestDatabase } from '../db/testing';
import { createArchiveRecord, publishArchiveRecord } from './archive-editor';
import { archiveRanks, setArchiveRanks } from './archive-ranks';
import { passportGet } from './passport';
import { member, meta, staff } from './relationships.test-support';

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
  archivist = await staff('ranks-archivist', 'archivist');
  admin = await staff('ranks-admin', 'admin');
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

async function publicRecord(name: string) {
  const r = await createArchiveRecord(archivist.principal, { primaryName: name, lifeStatus: 'deceased', allowDuplicate: true, reason: 'A fictional register.' }, meta);
  await publishArchiveRecord(archivist.principal, { personId: r.id }, meta);
  return r;
}

describe('archive ranks (ADR 0094)', () => {
  it('adds, changes and withdraws the ranks of a record kept by the archive, shown on its passport', async () => {
    const r = await publicRecord('Demo Rank Keeper');
    const saved = await setArchiveRanks(
      archivist.principal,
      {
        personId: r.id,
        ranks: [
          { rank: 'Demo first grade', date: '1951', description: null },
          { rank: '  Demo  inheritor ', date: '1962-05', description: 'A fictional title.\n\n\n\nFrom a demo register.' },
        ],
      },
      meta,
    );
    expect(saved.changed).toBe(true);
    // The latest first; text tidied, the description keeps one empty line.
    expect(saved.ranks.map((x) => [x.rank, x.date, x.dateText, x.description])).toEqual([
      ['Demo inheritor', '1962-05', 'May 1962', 'A fictional title.\n\nFrom a demo register.'],
      ['Demo first grade', '1951', '1951', null],
    ]);

    const passport = await passportGet(null, { slug: r.slug });
    expect(passport.currentRank).toMatchObject({ title: 'Demo inheritor', byArchive: true, description: 'A fictional title.\n\nFrom a demo register.' });
    expect(passport.ranks.map((x) => x.title)).toEqual(['Demo inheritor', 'Demo first grade']);

    // The same list again changes nothing; a changed row is written, a row left out is withdrawn.
    const [inheritor, first] = saved.ranks;
    const again = await setArchiveRanks(archivist.principal, { personId: r.id, ranks: saved.ranks.map((x) => ({ id: x.id, rank: x.rank, date: x.date, description: x.description })) }, meta);
    expect(again.changed).toBe(false);
    const edited = await setArchiveRanks(admin.principal, { personId: r.id, ranks: [{ id: first!.id, rank: 'Demo first grade', date: '1952', description: 'Edited.' }] }, meta);
    expect(edited.ranks.map((x) => [x.id, x.date, x.description])).toEqual([[first!.id, '1952', 'Edited.']]);
    const [gone] = await getDb().select({ status: passportRank.status, withdrawnBy: passportRank.withdrawnByUserId }).from(passportRank).where(eq(passportRank.id, inheritor!.id));
    expect(gone).toEqual({ status: 'withdrawn', withdrawnBy: admin.account.id });
    expect((await passportGet(null, { slug: r.slug })).ranks.map((x) => x.title)).toEqual(['Demo first grade']);
    expect((await archiveRanks(archivist.principal, { slug: r.slug })).ranks).toHaveLength(1);

    // The audit rows carry counts, never a rank or a description.
    const audits = await getDb().select({ after: auditLog.after }).from(auditLog).where(and(eq(auditLog.subjectId, r.id), eq(auditLog.action, 'person.ranks')));
    expect(audits).toHaveLength(2);
    const text = JSON.stringify(audits);
    expect(text).not.toContain('Demo');
    expect(text).not.toContain('Edited');
  });

  it('names the wrong fields of each row and refuses a rank that is not on the record', async () => {
    const r = await publicRecord('Demo Rank Checks');
    const wrong = await failure(
      setArchiveRanks(
        archivist.principal,
        {
          personId: r.id,
          ranks: [
            { rank: 'Demo fine', date: '1950' },
            { rank: '', date: '1599' },
            { rank: 'Demo future', date: '2999', description: 'x'.repeat(501) },
          ],
        },
        meta,
      ),
    );
    expect(wrong.code).toBe('BAD_REQUEST');
    expect(Object.keys(wrong.fields).sort()).toEqual(['ranks.1.date', 'ranks.1.rank', 'ranks.2.date', 'ranks.2.description']);
    const tooMany = await failure(setArchiveRanks(archivist.principal, { personId: r.id, ranks: Array.from({ length: 11 }, (_, i) => ({ rank: `Demo ${i}` })) }, meta));
    expect(tooMany.fields).toEqual({ ranks: 'Add at most 10 ranks.' });

    const other = await publicRecord('Demo Rank Other');
    const [theirs] = (await setArchiveRanks(archivist.principal, { personId: other.id, ranks: [{ rank: 'Demo other rank' }] }, meta)).ranks;
    expect((await failure(setArchiveRanks(archivist.principal, { personId: r.id, ranks: [{ id: theirs!.id, rank: 'Demo moved' }] }, meta))).code).toBe('BAD_REQUEST');
    // A rank without a date is kept and shown as "Date not recorded".
    const undated = await setArchiveRanks(archivist.principal, { personId: r.id, ranks: [{ rank: 'Demo undated' }] }, meta);
    expect(undated.ranks[0]).toMatchObject({ date: null, dateText: 'Date not recorded' });
  });

  it('is for archivists and administrators, and only for records without an owner', async () => {
    const r = await publicRecord('Demo Rank Access');
    const moderator = await staff('ranks-moderator', 'moderator');
    expect((await failure(archiveRanks(moderator.principal, { slug: r.slug }))).code).toBe('FORBIDDEN');
    expect((await failure(setArchiveRanks(moderator.principal, { personId: r.id, ranks: [] }, meta))).code).toBe('FORBIDDEN');
    expect((await failure(setArchiveRanks(null, { personId: r.id, ranks: [] }, meta))).code).toBe('UNAUTHORIZED');

    const someone = await member('ranks-member');
    expect((await failure(setArchiveRanks(archivist.principal, { personId: someone.personId!, ranks: [{ rank: 'Demo' }] }, meta))).code).toBe('FORBIDDEN');
    const view = await archiveRanks(archivist.principal, { slug: someone.slug! });
    expect(view.editable).toBe(false);
    expect(view.refusal).toMatch(/member’s own record/);
  });
});
