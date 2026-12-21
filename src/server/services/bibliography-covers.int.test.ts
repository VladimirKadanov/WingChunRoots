// The cover picture of a book or article (ADR 0101), against PostGIS and a filesystem photo store:
// who may set and remove it, what is stored (no metadata), who may read it, and staff moderation.

import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { startAuthTestDatabase, stopAuthTestDatabase } from '../auth/test-support';
import { getDb } from '../db';
import { auditLog, bibliographyEntry, notification } from '../db/schema';
import type { TestDatabase } from '../db/testing';
import { handlePhotoRequest } from '../photo-http';
import { containsAscii, jpegWithGps, plainImage, TEST_EXIF_CAMERA } from '../storage/test-images';
import { createArchiveRecord, publishArchiveRecord } from './archive-editor';
import { addBibliographyEntry, libraryCatalogue, myBibliography, profileBibliography, removeBibliographyEntry, tieBibliographyEntry } from './bibliography';
import { removeBibliographyCover, setBibliographyCover } from './bibliography-covers';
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
const photoRoot = mkdtempSync(path.join(tmpdir(), 'wcr-bibliography-covers-int-'));
const saved = { media: process.env.MEDIA_STORAGE, mediaDir: process.env.MEDIA_STORAGE_DIR };

beforeAll(async () => {
  process.env.MEDIA_STORAGE = 'filesystem';
  process.env.MEDIA_STORAGE_DIR = photoRoot;
  testDb = await startAuthTestDatabase();
  archivist = await staff('covers-archivist', 'archivist');
  moderator = await staff('covers-moderator', 'moderator');
});

afterAll(async () => {
  await stopAuthTestDatabase(testDb);
  rmSync(photoRoot, { recursive: true, force: true });
  for (const [name, value] of [
    ['MEDIA_STORAGE', saved.media],
    ['MEDIA_STORAGE_DIR', saved.mediaDir],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const filesIn = (root: string) =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => path.join(d.parentPath, d.name));

const file = (bytes: Uint8Array, name = 'demo-cover.png', type = 'image/png') => new File([new Uint8Array(bytes)], name, { type });

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

function addressOf(url: string) {
  const [, , , id, hash, name] = url.split('/');
  return { id: id!, hash: hash!, file: name! };
}

const fetchCover = (url: string) => handlePhotoRequest(new Request(`http://localhost${url}`), addressOf(url), { kind: 'bibliography' });

let n = 0;
const title = (stem: string) => `${stem} ${++n} ${Math.random().toString(36).slice(2, 8)}`;

describe('book and article covers (ADR 0101)', () => {
  it('the account that entered a work sets a cover without metadata; profiles and the library show it; a new one replaces the old', async () => {
    const a = await member('covers-a');
    const work = await addBibliographyEntry(a.principal, { personId: a.personId, role: 'author', work: { kind: 'book', title: title('Demo Covered Book') } }, meta);
    const before = filesIn(photoRoot).length;
    const first = await setBibliographyCover(a.principal, { entryId: work.id, file: file(await jpegWithGps(300, 450), 'demo.jpg', 'image/jpeg') }, meta);
    expect(first.replaced).toBe(false);
    const stored = filesIn(photoRoot).slice(before);
    expect(stored.length).toBe(2);
    const own = (await myBibliography(a.principal)).works.find((w) => w.id === work.id)!;
    expect(own.cover?.large).toMatch(new RegExp(`^/api/bibliography-covers/${work.id}/[0-9a-f]{16}/512\\.webp$`));
    // Served to anyone while the profile is public, with no EXIF of the upload left in it.
    const response = await fetchCover(own.cover!.large);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/webp');
    expect(containsAscii(new Uint8Array(await response.arrayBuffer()), TEST_EXIF_CAMERA)).toBe(false);
    const profile = await profileBibliography(null, { slug: a.slug });
    expect(profile.works.find((w) => w.id === work.id)?.cover).toEqual(own.cover);
    expect((await libraryCatalogue(null, { q: own.title })).works[0]?.cover).toEqual(own.cover);

    // A new cover gets a new address; the old one is gone.
    const second = await setBibliographyCover(a.principal, { entryId: work.id, file: file(await plainImage('png', 200, 300)) }, meta);
    expect(second.replaced).toBe(true);
    const now = (await myBibliography(a.principal)).works.find((w) => w.id === work.id)!.cover!;
    expect(now.large).not.toBe(own.cover!.large);
    expect((await fetchCover(own.cover!.large)).status).toBe(404);
    expect(filesIn(photoRoot).length).toBe(before + 2);
    const actions = await getDb().select({ action: auditLog.action }).from(auditLog).where(and(eq(auditLog.subjectType, 'bibliography_entry'), eq(auditLog.subjectId, work.id)));
    expect(actions.map((x) => x.action).filter((x) => x.startsWith('bibliography.cover'))).toEqual(['bibliography.cover_set', 'bibliography.cover_set']);
  });

  it('refuses anyone who may not change the work, and a file that is not a picture', async () => {
    const a = await member('covers-owner');
    const b = await member('covers-other');
    const work = await addBibliographyEntry(a.principal, { personId: a.personId, role: 'author', work: { kind: 'article', title: title('Demo Article') } }, meta);
    await tieBibliographyEntry(b.principal, { personId: b.personId, entryId: work.id, role: 'about' }, meta);
    const picture = file(await plainImage('png', 120, 160));
    expect(await codeOf(setBibliographyCover(b.principal, { entryId: work.id, file: picture }, meta))).toBe('FORBIDDEN');
    expect(await codeOf(setBibliographyCover(moderator.principal, { entryId: work.id, file: picture }, meta))).toBe('FORBIDDEN');
    expect(await codeOf(setBibliographyCover(null, { entryId: work.id, file: picture }, meta))).toBe('UNAUTHORIZED');
    const notImage = await codeOf(setBibliographyCover(a.principal, { entryId: work.id, file: file(new TextEncoder().encode('%PDF-1.4 demo'), 'demo.pdf', 'application/pdf') }, meta));
    expect(notImage).toBe('UNSUPPORTED_MEDIA_TYPE');
    // The archive may change any work's cover.
    expect(await codeOf(setBibliographyCover(archivist.principal, { entryId: work.id, file: picture }, meta))).toBe('ok');
    // B may not remove it; A may, without a reason.
    expect(await codeOf(removeBibliographyCover(b.principal, { entryId: work.id }, meta))).toBe('FORBIDDEN');
    expect((await removeBibliographyCover(a.principal, { entryId: work.id }, meta)).removed).toBe(true);
    const [row] = await getDb().select({ key: bibliographyEntry.coverStorageKey }).from(bibliographyEntry).where(eq(bibliographyEntry.id, work.id));
    expect(row?.key).toBeNull();
  });

  it('hides the cover of a work only on hidden profiles, and of a work taken down', async () => {
    const hidden = await member('covers-hidden', { hidden: true });
    const work = await addBibliographyEntry(hidden.principal, { personId: hidden.personId, role: 'author', work: { kind: 'book', title: title('Demo Hidden Cover') } }, meta);
    await setBibliographyCover(hidden.principal, { entryId: work.id, file: file(await plainImage('png', 120, 160)) }, meta);
    const cover = (await myBibliography(hidden.principal)).works[0]!.cover!;
    expect((await fetchCover(cover.small)).status).toBe(404);

    const record = await createArchiveRecord(archivist.principal, { primaryName: 'Demo Cover Record', lifeStatus: 'deceased', allowDuplicate: true, reason: 'A fictional register.' }, meta);
    await publishArchiveRecord(archivist.principal, { personId: record.id }, meta);
    const shown = await addBibliographyEntry(archivist.principal, { personId: record.id, role: 'about', work: { kind: 'book', title: title('Demo Shown Cover') } }, meta);
    await setBibliographyCover(archivist.principal, { entryId: shown.id, file: file(await plainImage('png', 120, 160)) }, meta);
    const url = (await profileBibliography(null, { slug: record.slug })).works.find((w) => w.id === shown.id)!.cover!.small;
    expect((await fetchCover(url)).status).toBe(200);
    await removeBibliographyEntry(moderator.principal, { entryId: shown.id, reason: 'A fictional duplicate.' }, meta);
    expect((await fetchCover(url)).status).toBe(404);
  });

  it('lets staff remove only the cover with a reason, telling the account that entered the work', async () => {
    const a = await member('covers-moderated');
    const work = await addBibliographyEntry(a.principal, { personId: a.personId, role: 'author', work: { kind: 'book', title: title('Demo Moderated Cover') } }, meta);
    await setBibliographyCover(a.principal, { entryId: work.id, file: file(await plainImage('png', 120, 160)) }, meta);
    expect(await codeOf(removeBibliographyCover(moderator.principal, { entryId: work.id }, meta))).toBe('BAD_REQUEST');
    const unverified = await staff('covers-unverified', 'moderator', { unverified: true });
    expect(await codeOf(removeBibliographyCover(unverified.principal, { entryId: work.id, reason: 'A fictional reason.' }, meta))).toBe('FORBIDDEN');
    expect((await removeBibliographyCover(moderator.principal, { entryId: work.id, reason: 'A fictional wrong picture.' }, meta)).removed).toBe(true);
    const sent = await getDb().select({ payload: notification.payload }).from(notification).where(and(eq(notification.userId, a.account.id), eq(notification.template, 'content.removed')));
    expect(sent.some((x) => (x.payload as { content?: string }).content === 'bibliography_cover')).toBe(true);
    // The work itself stays on the profile.
    expect((await profileBibliography(null, { slug: a.slug })).works.find((w) => w.id === work.id)?.cover).toBeNull();
  });
});
