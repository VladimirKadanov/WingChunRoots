// Books and articles (owner decision 2026-12-21, docs/adr/0100-bibliography.md), against a migrated
// throwaway database: one work tied to several profiles, who may add, change, tie and untie (an
// account on its own profile, the archive's staff on a record no account owns), the field checks,
// the duplicate check, the public list (public people only, the other people of each work), the
// moderators' removal (hidden everywhere, the account that entered it told), a merge of two archive
// records, and audit rows without titles. Fictional data only (D20): demo- slugs and invented names.

import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { startAuthTestDatabase, stopAuthTestDatabase } from '../auth/test-support';
import { getDb } from '../db';
import { auditLog, bibliographyPerson, notification } from '../db/schema';
import type { TestDatabase } from '../db/testing';
import { createArchiveRecord, publishArchiveRecord } from './archive-editor';
import { mergeArchiveRecord } from './archive-merge';
import {
  addBibliographyEntry,
  archiveBibliography,
  cleanIsbn,
  libraryCatalogue,
  myBibliography,
  profileBibliography,
  removeBibliographyEntry,
  searchBibliography,
  tieBibliographyEntry,
  untieBibliographyEntry,
  updateBibliographyEntry,
} from './bibliography';
import { member, meta, staff } from './relationships.test-support';

vi.mock('next/cache', () => ({
  cacheTag: () => undefined,
  cacheLife: () => undefined,
  revalidateTag: () => undefined,
  updateTag: () => undefined,
}));

let testDb: TestDatabase | undefined;
let archivist: Awaited<ReturnType<typeof staff>>;
let moderator: Awaited<ReturnType<typeof staff>>;

beforeAll(async () => {
  testDb = await startAuthTestDatabase();
  archivist = await staff('works-archivist', 'archivist');
  moderator = await staff('works-moderator', 'moderator');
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

let titles = 0;
const title = (stem: string) => `${stem} ${++titles} ${Math.random().toString(36).slice(2, 8)}`;

async function publicRecord(name: string) {
  const r = await createArchiveRecord(archivist.principal, { primaryName: name, lifeStatus: 'deceased', allowDuplicate: true, reason: 'A fictional register.' }, meta);
  await publishArchiveRecord(archivist.principal, { personId: r.id }, meta);
  return r;
}

describe('books and articles (ADR 0100)', () => {
  it('ties one work to several profiles and shows it on each public profile, with the others', async () => {
    const writer = await member('works-writer');
    const master = await publicRecord('Demo Works Master');
    const name = title('Demo Notes on the Forms');
    const work = await addBibliographyEntry(
      writer.principal,
      { personId: writer.personId, role: 'author', work: { kind: 'book', title: name, lang: 'bg', titleEn: 'Demo Notes', authors: 'Demo Writer', year: '2001', container: 'Demo Press', isbn: '978-0-00-000000-2', url: 'https://example.test/demo-notes', note: 'Pages 10–20.\n\nSecond edition.' } },
      meta,
    );
    await tieBibliographyEntry(archivist.principal, { personId: master.id, entryId: work.id, role: 'about' }, meta);

    const own = await profileBibliography(null, { slug: writer.slug });
    expect(own.works).toHaveLength(1);
    expect(own.works[0]).toMatchObject({ role: 'author', kind: 'book', title: name, lang: 'bg', titleEn: 'Demo Notes', year: 2001, isbn: '9780000000002', note: 'Pages 10–20.\n\nSecond edition.' });
    expect(own.works[0]!.people).toEqual([{ slug: master.slug, displayName: 'Demo Works Master', role: 'about' }]);
    const theirs = await profileBibliography(null, { slug: master.slug });
    expect(theirs.works[0]).toMatchObject({ role: 'about', title: name });
    expect(theirs.works[0]!.people.map((p) => p.slug)).toEqual([writer.slug]);

    // The editors' views: the writer may change the details, the archive too; the count of other profiles.
    const mine = await myBibliography(writer.principal);
    expect(mine.works[0]).toMatchObject({ id: work.id, canEdit: true, otherProfiles: 1, removed: null });
    const kept = await archiveBibliography(archivist.principal, { slug: master.slug });
    expect(kept).toMatchObject({ editable: true });
    expect(kept.works[0]).toMatchObject({ canEdit: true, role: 'about' });

    // The search finds it by a word of the title, the author or the ISBN, and says it is tied.
    const hits = await searchBibliography(writer.principal, { q: name.split(' ').slice(1, 3).join(' '), personId: writer.personId });
    expect(hits.hits.map((h) => ({ id: h.id, tied: h.tied }))).toEqual([{ id: work.id, tied: true }]);
    expect((await searchBibliography(writer.principal, { q: '9780000000002' })).hits.map((h) => h.id)).toContain(work.id);
  });

  it('lets an account change only its own profile, and the archive only records no account owns', async () => {
    const a = await member('works-a');
    const b = await member('works-b');
    const record = await publicRecord('Demo Works Record');
    const input = (personId: string) => ({ personId, role: 'author', work: { kind: 'article', title: title('Demo Article') } });
    expect((await failure(addBibliographyEntry(a.principal, input(b.personId), meta))).code).toBe('FORBIDDEN');
    expect((await failure(addBibliographyEntry(a.principal, input(record.id), meta))).code).toBe('FORBIDDEN');
    expect((await failure(addBibliographyEntry(archivist.principal, input(a.personId), meta))).code).toBe('FORBIDDEN');
    expect((await failure(addBibliographyEntry(moderator.principal, input(record.id), meta))).code).toBe('FORBIDDEN');
    const unverified = await staff('works-unverified', 'archivist', { unverified: true });
    expect((await failure(addBibliographyEntry(unverified.principal, input(record.id), meta))).code).toBe('SECOND_FACTOR_REQUIRED');
    expect((await failure(addBibliographyEntry(archivist.principal, input(record.id), meta))).code).toBe('OK');

    // B ties A's work to their own profile but cannot change its details; the archive can.
    const work = await addBibliographyEntry(a.principal, input(a.personId), meta);
    await tieBibliographyEntry(b.principal, { personId: b.personId, entryId: work.id, role: 'mentioned' }, meta);
    expect((await myBibliography(b.principal)).works.find((w) => w.id === work.id)).toMatchObject({ canEdit: false, role: 'mentioned' });
    expect((await failure(updateBibliographyEntry(b.principal, { entryId: work.id, work: { kind: 'article', title: 'Demo Changed' } }, meta))).code).toBe('FORBIDDEN');
    const changed = await updateBibliographyEntry(archivist.principal, { entryId: work.id, work: { kind: 'article', title: title('Demo Corrected'), year: 1999 } }, meta);
    expect(changed.changed).toBe(true);
    // A second change of the role, and the same role again (nothing changes).
    expect((await tieBibliographyEntry(b.principal, { personId: b.personId, entryId: work.id, role: 'about' }, meta)).changed).toBe(true);
    expect((await tieBibliographyEntry(b.principal, { personId: b.personId, entryId: work.id, role: 'about' }, meta)).changed).toBe(false);

    // Untie: off B's profile, still in the catalogue and on A's.
    expect((await untieBibliographyEntry(b.principal, { personId: b.personId, entryId: work.id }, meta)).changed).toBe(true);
    expect((await myBibliography(b.principal)).works.some((w) => w.id === work.id)).toBe(false);
    expect((await myBibliography(a.principal)).works.some((w) => w.id === work.id)).toBe(true);
  });

  it('stops the account that entered a work changing it once the work is off its own profile', async () => {
    const a = await member('works-gone-a');
    const b = await member('works-gone-b');
    const work = await addBibliographyEntry(a.principal, { personId: a.personId, role: 'author', work: { kind: 'book', title: title('Demo Left Book') } }, meta);
    await tieBibliographyEntry(b.principal, { personId: b.personId, entryId: work.id, role: 'about' }, meta);
    await untieBibliographyEntry(a.principal, { personId: a.personId, entryId: work.id }, meta);
    expect((await failure(updateBibliographyEntry(a.principal, { entryId: work.id, work: { kind: 'book', title: 'Demo Rewritten' } }, meta))).code).toBe('FORBIDDEN');
  });

  it('checks the fields and refuses a second work with the same title and year unless told it is another', async () => {
    const a = await member('works-fields');
    const bad = await failure(
      addBibliographyEntry(a.principal, { personId: a.personId, role: 'friend', work: { kind: 'poem', title: '  ', lang: 'xx', year: '1500', isbn: '12345', url: 'http://example.test/x', note: 'x'.repeat(1001) } }, meta),
    );
    expect(bad.code).toBe('BAD_REQUEST');
    expect(Object.keys(bad.fields).sort()).toEqual(['role', 'work.isbn', 'work.kind', 'work.lang', 'work.note', 'work.title', 'work.url', 'work.year'].sort());
    expect(cleanIsbn('ISBN 0-306-40615-x')).toBe('030640615X');
    expect(cleanIsbn('978 0 306 40615 7')).toBe('9780306406157');
    expect(cleanIsbn('12345')).toBeNull();

    const name = title('Demo Twice');
    await addBibliographyEntry(a.principal, { personId: a.personId, role: 'author', work: { kind: 'book', title: name, year: '2010' } }, meta);
    const again = await failure(addBibliographyEntry(a.principal, { personId: a.personId, role: 'author', work: { kind: 'book', title: name.toUpperCase(), year: '2010' } }, meta));
    expect(again.code).toBe('CONFLICT');
    expect(again.fields['work.title']).toMatch(/already in the catalogue/);
    expect((await failure(addBibliographyEntry(a.principal, { personId: a.personId, role: 'author', work: { kind: 'book', title: name, year: '2010' }, allowDuplicate: true }, meta))).code).toBe('OK');
  });

  it('shows nothing of a person who is not public', async () => {
    const hidden = await member('works-hidden', { hidden: true });
    await addBibliographyEntry(hidden.principal, { personId: hidden.personId, role: 'author', work: { kind: 'book', title: title('Demo Hidden Book') } }, meta);
    expect((await failure(profileBibliography(null, { slug: hidden.slug }))).code).toBe('NOT_FOUND');
  });

  it('finds in the catalogue a work only on a hidden profile for its own account and the archive, not for others', async () => {
    const hidden = await member('works-hidden-search', { hidden: true });
    const other = await member('works-hidden-other');
    const name = title('Demo Unseen Treatise');
    await addBibliographyEntry(hidden.principal, { personId: hidden.personId, role: 'author', work: { kind: 'book', title: name } }, meta);
    const found = async (p: typeof other.principal, personId?: string) => (await searchBibliography(p, { q: name, personId })).hits.length;
    expect(await found(hidden.principal, hidden.personId)).toBe(1);
    expect(await found(archivist.principal)).toBe(1);
    expect(await found(other.principal, other.personId)).toBe(0);
    // Another person's profile id is not an answer to "is it on this profile".
    const record = await publicRecord('Demo Search Record');
    const seen = title('Demo Seen Book');
    await addBibliographyEntry(archivist.principal, { personId: record.id, role: 'about', work: { kind: 'book', title: seen } }, meta);
    const hits = (await searchBibliography(other.principal, { q: seen, personId: record.id })).hits;
    expect(hits).toHaveLength(1);
    expect(hits[0]?.tied).toBe(false);
  });

  it('lists in the public library only works on a public profile, searched and filtered', async () => {
    const record = await publicRecord('Demo Library Record');
    const hidden = await member('works-library-hidden', { hidden: true });
    const stem = title('Demo Shelf');
    await addBibliographyEntry(archivist.principal, { personId: record.id, role: 'about', work: { kind: 'article', title: `${stem} Seen`, lang: 'en', year: '1987' } }, meta);
    await addBibliographyEntry(hidden.principal, { personId: hidden.personId, role: 'author', work: { kind: 'book', title: `${stem} Unseen` } }, meta);
    const found = await libraryCatalogue(null, { q: stem });
    expect(found.works.map((w) => w.title)).toEqual([`${stem} Seen`]);
    expect(found.works[0]?.people).toEqual([expect.objectContaining({ slug: record.slug, role: 'about' })]);
    expect(found.langs).toContain('en');
    expect((await libraryCatalogue(null, { q: stem, kind: 'book' })).works).toHaveLength(0);
    expect((await libraryCatalogue(null, { q: `${stem} 1987`, kind: 'article', lang: 'en' })).total).toBe(1);
    // Unknown filters and pages read as none.
    expect((await libraryCatalogue(null, { q: stem, kind: 'poem', lang: 'xx', page: -3 })).page).toBe(1);
  });

  it('lets the moderators take a work off every public page, telling the account that entered it', async () => {
    const a = await member('works-removed');
    const record = await publicRecord('Demo Works Removed Record');
    const name = title('Demo Removed Book');
    const work = await addBibliographyEntry(a.principal, { personId: a.personId, role: 'author', work: { kind: 'book', title: name } }, meta);
    await tieBibliographyEntry(archivist.principal, { personId: record.id, entryId: work.id, role: 'about' }, meta);
    expect((await failure(removeBibliographyEntry(a.principal, { entryId: work.id, reason: 'Mine' }, meta))).code).toBe('FORBIDDEN');
    expect((await failure(removeBibliographyEntry(moderator.principal, { entryId: work.id, reason: ' ' }, meta))).code).toBe('BAD_REQUEST');
    const reason = 'The title belongs to another, fictional book.';
    expect((await removeBibliographyEntry(moderator.principal, { entryId: work.id, reason }, meta)).removed).toBe(true);

    expect((await profileBibliography(null, { slug: a.slug })).works).toEqual([]);
    expect((await profileBibliography(null, { slug: record.slug })).works).toEqual([]);
    expect((await myBibliography(a.principal)).works[0]).toMatchObject({ id: work.id, canEdit: false, removed: { reason } });
    expect((await searchBibliography(a.principal, { q: name })).hits).toEqual([]);
    expect((await failure(updateBibliographyEntry(a.principal, { entryId: work.id, work: { kind: 'book', title: 'Demo Back' } }, meta))).code).toBe('CONFLICT');
    const told = await getDb().select({ payload: notification.payload }).from(notification).where(and(eq(notification.userId, a.account.id), eq(notification.template, 'content.removed')));
    expect(told).toEqual([{ payload: { content: 'bibliography_entry', reason } }]);

    // The audit rows carry ids and counts, never the title.
    const rows = await getDb().select().from(auditLog).where(eq(auditLog.subjectId, work.id));
    expect(rows.map((r) => r.action).sort()).toEqual(['bibliography.add', 'bibliography.remove', 'bibliography.tie']);
    expect(JSON.stringify(rows)).not.toContain(name);
  });

  it('moves the works of a merged archive record to the kept one, once each', async () => {
    const from = await publicRecord('Demo Works Merge');
    const into = await publicRecord('Demo Works Merge');
    const shared = await addBibliographyEntry(archivist.principal, { personId: from.id, role: 'about', work: { kind: 'book', title: title('Demo Shared Book') } }, meta);
    await tieBibliographyEntry(archivist.principal, { personId: into.id, entryId: shared.id, role: 'mentioned' }, meta);
    const only = await addBibliographyEntry(archivist.principal, { personId: from.id, role: 'author', work: { kind: 'article', title: title('Demo Own Article') } }, meta);
    await mergeArchiveRecord(archivist.principal, { fromSlug: from.slug, intoSlug: into.slug, reason: 'The same fictional person.' }, meta);
    const ties = await getDb().select({ entryId: bibliographyPerson.entryId, role: bibliographyPerson.role }).from(bibliographyPerson).where(eq(bibliographyPerson.personId, into.id));
    expect(ties.sort((x, y) => x.entryId.localeCompare(y.entryId))).toEqual(
      [
        { entryId: shared.id, role: 'mentioned' },
        { entryId: only.id, role: 'author' },
      ].sort((x, y) => x.entryId.localeCompare(y.entryId)),
    );
    expect(await getDb().select().from(bibliographyPerson).where(eq(bibliographyPerson.personId, from.id))).toEqual([]);
  });
});
