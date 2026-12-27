// The thumbnails of profile videos (ADR 0102), against PostGIS and a filesystem photo store: what is
// asked of the providers, what is stored, who may read it, and what is deleted. No request leaves.

import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { startAuthTestDatabase, stopAuthTestDatabase } from '../auth/test-support';
import { getDb } from '../db';
import { person, personVideo, videoThumbnail } from '../db/schema';
import type { TestDatabase } from '../db/testing';
import { videoThumbnailsHandler } from '../jobs/video-thumbnails';
import { handlePhotoRequest } from '../photo-http';
import { createObjectStore } from '../storage';
import { bandedJpeg, imageFacts } from '../storage/test-images';
import { member } from './relationships.test-support';
import { fetchProviderPicture, refreshVideoThumbnails, type ThumbnailFetch, thumbnailUrls } from './video-thumbnails';

vi.mock('next/cache', () => ({
  cacheTag: () => undefined,
  cacheLife: () => undefined,
  revalidateTag: () => undefined,
  updateTag: () => undefined,
}));

const YOUTUBE = { provider: 'youtube', videoId: 'abcDEF12345' } as const;
const VIMEO = { provider: 'vimeo', videoId: '123456789' } as const;
const dir = mkdtempSync(path.join(tmpdir(), 'wcr-thumbnails-'));
const store = createObjectStore({ driver: 'filesystem', dir });
let testDb: TestDatabase | undefined;
let personId: string;
let picture: Uint8Array<ArrayBuffer>;

/** A provider that answers from a table of addresses; 404 for the rest. */
function provider(answers: Record<string, () => Response>) {
  const asked: string[] = [];
  const fetcher: ThumbnailFetch = async (url) => {
    asked.push(url);
    return answers[url]?.() ?? new Response(null, { status: 404 });
  };
  return { asked, fetcher };
}
const hq = 'https://i.ytimg.com/vi/abcDEF12345/hqdefault.jpg';
const max = 'https://i.ytimg.com/vi/abcDEF12345/maxresdefault.jpg';
const oembed = 'https://vimeo.com/api/oembed.json?url=https%3A%2F%2Fvimeo.com%2F123456789&width=1280';
const files = () => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).length;
const link = (...videos: (typeof YOUTUBE | typeof VIMEO)[]) =>
  getDb()
    .insert(personVideo)
    .values(videos.map((v, position) => ({ ...v, personId, position, title: 'Demo video' })));
const row = async () => (await getDb().select().from(videoThumbnail))[0];
const get = (address: string, headers?: HeadersInit) => {
  const [id, hash, file] = address.split('/').slice(-3) as [string, string, string];
  return handlePhotoRequest(new Request(`http://localhost${address}`, { headers }), { id, hash, file }, { kind: 'video', store });
};

beforeAll(async () => {
  testDb = await startAuthTestDatabase();
  const owner = await member('thumbnail-owner');
  const [own] = await getDb().select({ id: person.id }).from(person).where(eq(person.claimedByUserId, owner.account.id));
  personId = own!.id;
  picture = await bandedJpeg();
});

afterAll(async () => {
  rmSync(dir, { recursive: true, force: true });
  await stopAuthTestDatabase(testDb);
});

beforeEach(async () => {
  await getDb().delete(personVideo);
  await refreshVideoThumbnails(getDb(), { store, fetcher: provider({}).fetcher });
  expect(files()).toBe(0);
});

describe('what a provider is asked', () => {
  it('YouTube: the large picture, then the one every video has', async () => {
    const both = provider({ [max]: () => new Response(picture) });
    expect(await fetchProviderPicture(YOUTUBE, both.fetcher)).toEqual(picture);
    expect(both.asked).toEqual([max]);
    const small = provider({ [hq]: () => new Response(picture) });
    expect(await fetchProviderPicture(YOUTUBE, small.fetcher)).toEqual(picture);
    expect(small.asked).toEqual([max, hq]);
  });

  it('Vimeo: its answer is followed only to its own picture host', async () => {
    const good = provider({ [oembed]: () => Response.json({ thumbnail_url: 'https://i.vimeocdn.com/video/1.jpg' }), 'https://i.vimeocdn.com/video/1.jpg': () => new Response(picture) });
    expect(await fetchProviderPicture(VIMEO, good.fetcher)).toEqual(picture);
    for (const address of ['http://i.vimeocdn.com/1.jpg', 'https://i.vimeocdn.com.example.test/1.jpg', 'https://169.254.169.254/latest', 'https://i.vimeocdn.com:8443/1.jpg']) {
      const bad = provider({ [oembed]: () => Response.json({ thumbnail_url: address }) });
      await expect(fetchProviderPicture(VIMEO, bad.fetcher)).rejects.toThrow('unexpected picture host');
      expect(bad.asked).toEqual([oembed]);
    }
  });

  it('an answer that is too large is refused', async () => {
    const { fetcher } = provider({ [max]: () => new Response(new Uint8Array(5_000_001)) });
    await expect(fetchProviderPicture(YOUTUBE, fetcher)).rejects.toThrow('too large');
  });
});

describe('the pass of the worker', () => {
  it('stores one 16:9 WebP, served while the profile is public, and deletes it once unused', async () => {
    await link(YOUTUBE);
    const { asked, fetcher } = provider({ [hq]: () => new Response(picture) });
    expect(await refreshVideoThumbnails(getDb(), { store, fetcher })).toEqual({ stored: 1, missing: 0, failed: 0, deleted: 0, personIds: [personId] });
    expect(files()).toBeGreaterThan(0);
    // A second pass asks nothing.
    await refreshVideoThumbnails(getDb(), { store, fetcher });
    expect(asked).toHaveLength(2);

    const address = (await thumbnailUrls(getDb(), [YOUTUBE, VIMEO])).get('youtube:abcDEF12345')!;
    const answer = await get(address);
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toBe('image/webp');
    expect(await imageFacts(new Uint8Array(await answer.arrayBuffer()))).toMatchObject({ format: 'webp', width: 640, height: 360 });
    expect((await get(address, { 'if-none-match': answer.headers.get('etag')! })).status).toBe(304);
    expect((await get(address.replace('full.webp', '512.webp'))).status).toBe(404);

    await getDb().update(person).set({ visibility: 'involved_only' }).where(eq(person.id, personId));
    expect((await get(address)).status).toBe(404);
    await getDb().update(person).set({ visibility: 'public' }).where(eq(person.id, personId));
    expect((await get(address)).status).toBe(200);

    await getDb().delete(personVideo);
    expect((await get(address)).status).toBe(404);
    expect((await refreshVideoThumbnails(getDb(), { store, fetcher })).deleted).toBe(1);
    expect(files()).toBe(0);
    expect(await row()).toBeUndefined();
  });

  it('asks again later: a missing picture after a day, a failure after an hour', async () => {
    await link(YOUTUBE);
    expect((await refreshVideoThumbnails(getDb(), { store, fetcher: provider({}).fetcher })).missing).toBe(1);
    const later = provider({ [max]: () => new Response(null, { status: 500 }) });
    await refreshVideoThumbnails(getDb(), { store, fetcher: later.fetcher });
    expect(later.asked).toEqual([]);
    await getDb().update(videoThumbnail).set({ checkedAt: sql`now() - interval '1 day'` });
    expect((await refreshVideoThumbnails(getDb(), { store, fetcher: later.fetcher })).failed).toBe(1);
    expect(await row()).toMatchObject({ status: 'failed', attempts: 1, storageKey: null });
    await getDb().update(videoThumbnail).set({ checkedAt: sql`now() - interval '1 hour'` });
    // Not a picture: a failure too, and never stored.
    expect((await refreshVideoThumbnails(getDb(), { store, fetcher: provider({ [max]: () => new Response('<html>') }).fetcher })).failed).toBe(1);
    expect(await row()).toMatchObject({ status: 'failed', attempts: 2 });
    expect(files()).toBe(0);
    await getDb().update(videoThumbnail).set({ checkedAt: sql`now() - interval '1 hour'` });
    expect((await refreshVideoThumbnails(getDb(), { store, fetcher: provider({ [max]: () => new Response(picture) }).fetcher })).stored).toBe(1);
  });

  it('fetches a picture again when its file is gone', async () => {
    await link(YOUTUBE);
    const { fetcher } = provider({ [max]: () => new Response(picture) });
    await refreshVideoThumbnails(getDb(), { store, fetcher });
    const address = (await thumbnailUrls(getDb(), [YOUTUBE])).get('youtube:abcDEF12345')!;
    await store.delete(`${(await row())!.storageKey}/full`);
    expect((await get(address)).status).toBe(404);
    expect((await refreshVideoThumbnails(getDb(), { store, fetcher })).stored).toBe(1);
  });

  it('the job drops the cached videos of the profiles that got a picture', async () => {
    const tags: string[][] = [];
    const lines: string[] = [];
    const pass = { stored: 1, missing: 0, failed: 0, deleted: 0, personIds: ['p1'] };
    const handler = videoThumbnailsHandler(getDb(), (line) => lines.push(line), async (t) => void tags.push(t), async () => pass);
    await handler([{ id: 'job-1', data: {}, retryCount: 0, retryLimit: 3 }] as unknown as Parameters<typeof handler>[0]);
    expect(tags).toEqual([['person:p1']]);
    expect(lines).toEqual(['videos.thumbnails: stored 1, without a picture 0, failed 0, deleted 0']);
  });
});
