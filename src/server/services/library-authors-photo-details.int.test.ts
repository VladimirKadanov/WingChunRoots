// Suggested authors, works entered in the Library itself, and the year, place and people of a photo
// (owner decisions 2026-12-27, docs/adr/0104-library-authors-photo-details.md), against a migrated throwaway
// database. Fictional data only (D20).

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { startAuthTestDatabase, stopAuthTestDatabase } from '../auth/test-support';
import { getDb } from '../db';
import { auditLog, person } from '../db/schema';
import type { TestDatabase } from '../db/testing';
import { plainImage } from '../storage/test-images';
import { createArchiveRecord, publishArchiveRecord } from './archive-editor';
import { addArchivePhoto } from './archive-media';
import { mergeArchiveRecord } from './archive-merge';
import { archivePhoto, nameArchivePhotoPerson, unnameArchivePhotoPerson, updateArchivePhoto } from './archive-photo-details';
import { addBibliographyEntry, archiveBibliography, archiveWork, libraryCatalogue, myBibliography, profileBibliography, tieBibliographyEntry, updateBibliographyEntry } from './bibliography';
import { getGallery } from './gallery';
import { member, meta, staff } from './relationships.test-support';

vi.mock('next/cache', () => ({ cacheTag: () => undefined, cacheLife: () => undefined, revalidateTag: () => undefined, updateTag: () => undefined }));

let testDb: TestDatabase | undefined;
let archivist: Awaited<ReturnType<typeof staff>>;
let moderator: Awaited<ReturnType<typeof staff>>;

beforeAll(async () => {
  testDb = await startAuthTestDatabase();
  archivist = await staff('details-archivist', 'archivist');
  moderator = await staff('details-moderator', 'moderator');
});
afterAll(async () => {
  await stopAuthTestDatabase(testDb);
});

const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'OK',
    (e: unknown) => (e as { code?: string }).code ?? String(e),
  );

let n = 0;
/** An invented name nobody else in this file has: letters only. */
const unique = (stem: string) => `${stem} ${String.fromCharCode(65 + (n % 26))}${'aeiou'[n++ % 5]}ndemo`;

async function record(name: string, shown = true) {
  const r = await createArchiveRecord(archivist.principal, { primaryName: name, lifeStatus: 'deceased', allowDuplicate: true, reason: 'A fictional register.' }, meta);
  if (shown) await publishArchiveRecord(archivist.principal, { personId: r.id }, meta);
  return r;
}

async function photoOf(personId: string) {
  const file = new File([new Uint8Array(await plainImage('png', 160, 120))], 'demo.png', { type: 'image/png' });
  return (await addArchivePhoto(archivist.principal, { personId, file }, meta)).photo;
}

describe('suggested authors (ADR 0104)', () => {
  it('suggests every record an author’s name matches, ties none by itself, and stops once linked', async () => {
    const name = unique('Demo Siu');
    const one = await record(name);
    const two = await record(name);
    const subject = await record(unique('Demo Subject'));
    const reversed = [...name.split(' ').slice(1), 'Demo'].join(' ');
    const work = await addBibliographyEntry(archivist.principal, { personId: subject.id, role: 'about', work: { kind: 'book', title: unique('Demo Book'), authors: `Demo Nobody, ${reversed}` } }, meta);

    const suggested = (await archiveBibliography(archivist.principal, { slug: subject.slug })).works[0]!.authorMatches;
    expect(suggested.map((m) => m.person.slug).sort()).toEqual([one.slug, two.slug].sort());
    expect(suggested.every((m) => m.canLink)).toBe(true);
    expect((await profileBibliography(null, { slug: one.slug })).works).toEqual([]);

    await tieBibliographyEntry(archivist.principal, { personId: one.id, entryId: work.id, role: 'author' }, meta);
    expect((await profileBibliography(null, { slug: one.slug })).works[0]).toMatchObject({ role: 'author' });
    expect((await archiveWork(archivist.principal, { entryId: work.id })).authorMatches.map((m) => m.person.slug)).toEqual([two.slug]);
  });

  it('names a member’s own profile without offering to link it, and suggests nothing to members', async () => {
    const writer = await member('details-writer');
    const [row] = (await archiveWork(archivist.principal, { entryId: (await addBibliographyEntry(archivist.principal, { work: { kind: 'book', title: unique('Demo Book'), authors: 'Demo details writer' } }, meta)).id })).authorMatches;
    expect(row).toMatchObject({ canLink: false, person: { id: writer.personId } });
    const other = await member('details-other');
    await addBibliographyEntry(other.principal, { personId: other.personId, role: 'about', work: { kind: 'book', title: unique('Demo Book'), authors: 'Demo details writer' } }, meta);
    expect((await myBibliography(other.principal)).works[0]!.authorMatches).toEqual([]);
  });
});

describe('a work entered in the Library itself (ADR 0104)', () => {
  it('is for the archive’s staff, shows without a profile, and leaves when it is unlisted', async () => {
    const title = unique('Demo Library Book');
    const input = { work: { kind: 'book', title } };
    const user = await member('details-library');
    expect(await codeOf(addBibliographyEntry(null, input, meta))).toBe('UNAUTHORIZED');
    expect(await codeOf(addBibliographyEntry(user.principal, input, meta))).toBe('FORBIDDEN');
    expect(await codeOf(addBibliographyEntry(moderator.principal, input, meta))).toBe('FORBIDDEN');
    const { id } = await addBibliographyEntry(archivist.principal, input, meta);
    expect((await libraryCatalogue(null, { q: title })).works).toMatchObject([{ id, people: [] }]);

    const hidden = await record(unique('Demo Hidden'), false);
    await tieBibliographyEntry(archivist.principal, { personId: hidden.id, entryId: id, role: 'about' }, meta);
    expect((await libraryCatalogue(null, { q: title })).works[0]!.people).toEqual([]);
    expect((await archiveWork(archivist.principal, { entryId: id })).people).toMatchObject([{ role: 'about', canChange: true, person: { slug: hidden.slug, shown: false } }]);

    expect(await updateBibliographyEntry(archivist.principal, { entryId: id, work: input.work, libraryListed: false }, meta)).toMatchObject({ changed: true });
    expect((await libraryCatalogue(null, { q: title })).works).toEqual([]);
    const own = await addBibliographyEntry(user.principal, { personId: user.personId!, role: 'author', work: { kind: 'book', title: unique('Demo Book') } }, meta);
    expect(await codeOf(updateBibliographyEntry(user.principal, { entryId: own.id, work: { kind: 'book', title: 'Demo' }, libraryListed: true }, meta))).toBe('FORBIDDEN');
  });
});

describe('the details of a photo (ADR 0104)', () => {
  it('keeps the year, the place and the people; the public gallery names only public people', async () => {
    const owner = await record(unique('Demo Teacher'));
    const shown = await record(unique('Demo Shown'));
    const hidden = await record(unique('Demo Hidden'), false);
    const photo = await photoOf(owner.id);
    await updateArchivePhoto(archivist.principal, { photoId: photo.id, caption: ' A  fictional hall ', takenYear: '1965', takenPlace: 'Demo City' }, meta);
    await nameArchivePhotoPerson(archivist.principal, { photoId: photo.id, personId: shown.id }, meta);
    await nameArchivePhotoPerson(archivist.principal, { photoId: photo.id, personId: hidden.id }, meta);
    expect(await nameArchivePhotoPerson(archivist.principal, { photoId: photo.id, personId: shown.id }, meta)).toMatchObject({ changed: false });

    const view = await archivePhoto(archivist.principal, { photoId: photo.id });
    expect(view).toMatchObject({ caption: 'A fictional hall', takenYear: 1965, takenPlace: 'Demo City', editable: true });
    expect(view.people.map((p) => [p.slug, p.shown])).toEqual([[shown.slug, true], [hidden.slug, false]]);
    const seen = (await getGallery(null, { slug: owner.slug })).photos[0]!;
    expect(seen).toMatchObject({ takenYear: 1965, takenPlace: 'Demo City' });
    expect(seen.people.map((p) => p.slug)).toEqual([shown.slug]);
    expect(JSON.stringify(seen)).not.toContain(hidden.slug);

    // A person taken down later leaves the photo's public names.
    await getDb().update(person).set({ takenDownAt: new Date(), visibility: 'involved_only', takenDownVisibility: 'public', takenDownReason: 'A fictional reason.' }).where(eq(person.id, shown.id));
    expect((await getGallery(null, { slug: owner.slug })).photos[0]!.people).toEqual([]);

    const rows = await getDb().select().from(auditLog).where(eq(auditLog.subjectId, owner.id));
    const details = rows.filter((r) => r.action.startsWith('gallery.') && r.action !== 'gallery.add');
    expect(details.map((r) => r.action).sort()).toEqual(['gallery.details', 'gallery.person_add', 'gallery.person_add']);
    expect(JSON.stringify(details)).not.toMatch(/fictional hall|Demo City/);
  });

  it('refuses a year out of range, a member’s photo and anyone but the archive’s staff', async () => {
    const owner = await record(unique('Demo Teacher'));
    const photo = await photoOf(owner.id);
    const update = (takenYear: string) => codeOf(updateArchivePhoto(archivist.principal, { photoId: photo.id, takenYear }, meta));
    expect(await update('1700')).toBe('BAD_REQUEST');
    expect(await update('soon')).toBe('BAD_REQUEST');
    expect(await update(String(new Date().getUTCFullYear() + 1))).toBe('BAD_REQUEST');
    expect(await codeOf(archivePhoto(moderator.principal, { photoId: photo.id }))).toBe('FORBIDDEN');
    const user = await member('details-owner');
    await getDb().update(person).set({ claimedByUserId: null, stewardship: 'unclaimed' }).where(eq(person.id, user.personId));
    await getDb().update(person).set({ claimedByUserId: user.principal.user.id, stewardship: 'self', kind: 'living', lifeStatus: 'living' }).where(eq(person.id, owner.id));
    expect(await codeOf(updateArchivePhoto(archivist.principal, { photoId: photo.id, takenYear: '1965' }, meta))).toBe('FORBIDDEN');
    expect(await archivePhoto(archivist.principal, { photoId: photo.id })).toMatchObject({ editable: false });
  });

  it('follows a merge of two records, once per photo, and lets a name be taken off', async () => {
    const owner = await record(unique('Demo Teacher'));
    const from = await record(unique('Demo Double'));
    const into = await record(unique('Demo Double'));
    const both = await photoOf(owner.id);
    const only = await photoOf(owner.id);
    for (const [photoId, personId] of [[both.id, from.id], [both.id, into.id], [only.id, from.id]] as const) await nameArchivePhotoPerson(archivist.principal, { photoId, personId }, meta);
    await mergeArchiveRecord(archivist.principal, { fromSlug: from.slug, intoSlug: into.slug, reason: 'The same fictional person.' }, meta);
    for (const { id } of [both, only]) expect((await archivePhoto(archivist.principal, { photoId: id })).people.map((p) => p.slug)).toEqual([into.slug]);
    expect(await unnameArchivePhotoPerson(archivist.principal, { photoId: only.id, personId: into.id }, meta)).toMatchObject({ changed: true });
    expect((await archivePhoto(archivist.principal, { photoId: only.id })).people).toEqual([]);
  });
});
