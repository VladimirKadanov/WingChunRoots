// The thumbnails of profile videos (owner request 2026-12-27, docs/adr/0102-video-thumbnails.md).
// A profile shows a picture of each video, but a visitor's browser still sends nothing to YouTube or
// Vimeo before Play (ADR 0050): the worker fetches each picture once, encodes it again without
// metadata and keeps it in the photo store, and GET /api/video-thumbnails/... serves it from here.
//
//   refreshVideoThumbnails   the worker's pass (videos.thumbnails): fetch what is missing, delete
//                            what no profile links any more
//   thumbnailUrls            the addresses of the stored pictures, for people.videos
//   openVideoThumbnail       one picture, for everyone while a public profile has the video
//
// The addresses asked are built from the provider and the checked id alone, never from anything a
// member typed, and Vimeo's answer is followed only to its own picture host. Redirects are refused,
// answers are bounded in time and size. Logs carry counts only.

import { and, eq, inArray, ne, sql } from 'drizzle-orm';

import type { Database } from '../db';
import { getDb } from '../db';
import { personVideo, videoThumbnail } from '../db/schema';
import type { VIDEO_PROVIDERS } from '../db/schema/common';
import type { Principal } from '../auth/principal';
import type { Executor } from '../entitlements/access';
import { getPhotoStore, newStorageKey, type ObjectStore } from '../storage';
import { renderVideoThumbnail } from '../storage/photo';
import { readObjectBytes } from '../storage/read';
import { PHOTO_HASH_LENGTH } from './photo-refs';
import { etagMatches, type OpenPhotoOptions, PHOTO_ADDRESS, PHOTO_READ_TIMEOUT_MS, PHOTO_RENDITION_MAX_BYTES, type PhotoFile, photoEtag, sha256 } from './photos';

type VideoProvider = (typeof VIDEO_PROVIDERS)[number];
interface VideoRef {
  provider: VideoProvider;
  videoId: string;
}

/** The global fetch, or a stand-in (tests never reach the providers). */
export type ThumbnailFetch = (url: string, init: RequestInit) => Promise<Response>;

const FETCH_TIMEOUT_MS = 8_000;
const PICTURE_MAX_BYTES = 5_000_000;
/** Videos asked for in one pass: at most 3 requests each, so a pass stays inside the job's expiry. */
const BATCH = 20;
const FILE = 'full';

class ProviderError extends Error {
  override name = 'ProviderError';
}

/** The body, given up as soon as it is longer than allowed. */
async function boundedBytes(response: Response): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > PICTURE_MAX_BYTES) throw new ProviderError('answer too large');
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** One answer of a provider: its bytes, or null when there is nothing there (removed or private). */
async function ask(url: string, fetcher: ThumbnailFetch): Promise<Uint8Array | null> {
  const response = await fetcher(url, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) {
    await response.body?.cancel();
    if ([401, 403, 404, 410].includes(response.status)) return null;
    throw new ProviderError(`answered ${response.status}`);
  }
  return boundedBytes(response);
}

/** The provider's own picture of a video; null when it has none. */
export async function fetchProviderPicture({ provider, videoId }: VideoRef, fetcher: ThumbnailFetch): Promise<Uint8Array | null> {
  if (provider === 'youtube') {
    // The large picture exists only for HD videos; the 480 × 360 one for every video.
    return (await ask(`https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`, fetcher)) ?? ask(`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`, fetcher);
  }
  const answer = await ask(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(`https://vimeo.com/${videoId}`)}&width=1280`, fetcher);
  if (!answer) return null;
  const { thumbnail_url: address } = JSON.parse(Buffer.from(answer).toString('utf8')) as { thumbnail_url?: unknown };
  if (typeof address !== 'string') return null;
  const url = new URL(address);
  if (url.protocol !== 'https:' || url.hostname !== 'i.vimeocdn.com' || url.port || url.username || url.password) throw new ProviderError('unexpected picture host');
  return ask(url.href, fetcher);
}

export interface ThumbnailPass {
  stored: number;
  missing: number;
  failed: number;
  deleted: number;
  /** The people whose profiles have a new picture: their cached videos are to be dropped. */
  personIds: string[];
}

/**
 * One pass over the videos of all profiles. New ones are asked for at once; one without a picture
 * again after a day, one that failed after an hour (a day after six failures). One video's failure
 * never stops the others.
 */
export async function refreshVideoThumbnails(
  db: Database,
  { store = getPhotoStore(), fetcher = (url, init) => fetch(url, init) }: { store?: ObjectStore; fetcher?: ThumbnailFetch } = {},
): Promise<ThumbnailPass> {
  const pass: ThumbnailPass = { stored: 0, missing: 0, failed: 0, deleted: 0, personIds: [] };

  // Pictures no profile links any more (a removed video, a deleted account): the file first, so a
  // failure leaves the row for the next pass.
  const unlinked = sql`NOT EXISTS (SELECT 1 FROM person_video v WHERE v.provider = ${videoThumbnail.provider} AND v.video_id = ${videoThumbnail.videoId})`;
  const unused = await db.select({ id: videoThumbnail.id, key: videoThumbnail.storageKey }).from(videoThumbnail).where(unlinked);
  for (const { id, key } of unused) {
    if (key) await store.delete(`${key}/${FILE}`);
    await db.delete(videoThumbnail).where(and(eq(videoThumbnail.id, id), unlinked));
    pass.deleted += 1;
  }

  const due = await db.execute<{ provider: VideoProvider; video_id: string }>(sql`
    SELECT v.provider, v.video_id
      FROM person_video v
      LEFT JOIN video_thumbnail t ON t.provider = v.provider AND t.video_id = v.video_id
     WHERE t.id IS NULL
        OR (t.status = 'missing' AND t.checked_at < now() - interval '23 hours')
        OR (t.status = 'failed' AND t.checked_at < now() - CASE WHEN t.attempts >= 6 THEN interval '23 hours' ELSE interval '50 minutes' END)
     GROUP BY v.provider, v.video_id, t.checked_at
     ORDER BY t.checked_at NULLS FIRST
     LIMIT ${BATCH}`);

  const people = new Set<string>();
  for (const row of due.rows) {
    const video: VideoRef = { provider: row.provider, videoId: row.video_id };
    let picture: Uint8Array | null;
    try {
      const original = await fetchProviderPicture(video, fetcher);
      picture = original && (await renderVideoThumbnail(original));
    } catch {
      await db
        .insert(videoThumbnail)
        .values({ ...video, status: 'failed', attempts: 1 })
        .onConflictDoUpdate({
          target: [videoThumbnail.provider, videoThumbnail.videoId],
          set: { status: 'failed', attempts: sql`${videoThumbnail.attempts} + 1`, checkedAt: sql`now()`, updatedAt: sql`now()` },
          setWhere: ne(videoThumbnail.status, 'ready'),
        });
      pass.failed += 1;
      continue;
    }
    const key = picture && newStorageKey('photos');
    const hash = picture && sha256(picture);
    if (picture && key && hash) await store.put(`${key}/${FILE}`, picture, { contentType: 'image/webp', sha256: hash });
    const state = { status: picture ? ('ready' as const) : ('missing' as const), storageKey: key, sha256: hash, attempts: 0 };
    // Another pass may have stored it meanwhile: its row stays, and this file goes.
    const written = await db
      .insert(videoThumbnail)
      .values({ ...video, ...state })
      .onConflictDoUpdate({
        target: [videoThumbnail.provider, videoThumbnail.videoId],
        set: { ...state, checkedAt: sql`now()`, updatedAt: sql`now()` },
        setWhere: ne(videoThumbnail.status, 'ready'),
      })
      .returning({ id: videoThumbnail.id });
    if (!key) {
      pass.missing += 1;
      continue;
    }
    if (written.length === 0) {
      await store.delete(`${key}/${FILE}`);
      continue;
    }
    pass.stored += 1;
    const owners = await db
      .selectDistinct({ id: personVideo.personId })
      .from(personVideo)
      .where(and(eq(personVideo.provider, video.provider), eq(personVideo.videoId, video.videoId)));
    for (const { id } of owners) people.add(id);
  }
  pass.personIds = [...people];
  return pass;
}

/** The address of each video's stored picture, by `<provider>:<video id>`; a video without one is left out. */
export async function thumbnailUrls(db: Executor, videos: readonly VideoRef[]): Promise<Map<string, string>> {
  if (videos.length === 0) return new Map();
  const rows = await db
    .select({ id: videoThumbnail.id, provider: videoThumbnail.provider, videoId: videoThumbnail.videoId, sha: videoThumbnail.sha256 })
    .from(videoThumbnail)
    .where(
      and(
        eq(videoThumbnail.status, 'ready'),
        inArray(
          videoThumbnail.videoId,
          videos.map((v) => v.videoId),
        ),
      ),
    );
  return new Map(rows.map((r) => [`${r.provider}:${r.videoId}`, `/api/video-thumbnails/${r.id}/${r.sha!.slice(0, PHOTO_HASH_LENGTH)}/${FILE}.webp`]));
}

/**
 * The picture for GET /api/video-thumbnails/<id>/<hash>/full.webp: for everyone while a public
 * profile has the video; null (404) for everything else. The read rules of openPhoto (photos.ts).
 * A picture whose file is gone (a restored database without it) loses its row, so the next pass
 * fetches it again: these files are not in the backup.
 */
export async function openVideoThumbnail(
  _principal: Principal | null,
  address: { id: string; hash: string; file: string },
  store: ObjectStore = getPhotoStore(),
  options: OpenPhotoOptions = {},
): Promise<PhotoFile | null> {
  if (!PHOTO_ADDRESS.id.safeParse(address.id).success || !PHOTO_ADDRESS.hash.safeParse(address.hash).success || address.file !== `${FILE}.webp`) return null;
  const db = getDb();
  const found = await db.execute<{ key: string; sha: string }>(sql`
    SELECT t.storage_key AS key, t.sha256 AS sha
      FROM video_thumbnail t
     WHERE t.id = ${address.id}::uuid AND t.status = 'ready'
       AND EXISTS (SELECT 1 FROM person_video v JOIN v_public_person p ON p.id = v.person_id WHERE v.provider = t.provider AND v.video_id = t.video_id)`);
  const row = found.rows[0];
  if (!row || !row.sha.startsWith(address.hash)) return null;
  if (etagMatches(options.ifNoneMatch, photoEtag(row.sha))) return { notModified: true, sha256: row.sha, public: true };
  const bytes = await readObjectBytes(store, `${row.key}/${FILE}`, {
    timeoutMs: options.timeoutMs ?? PHOTO_READ_TIMEOUT_MS,
    maxBytes: PHOTO_RENDITION_MAX_BYTES,
    signal: options.signal,
  });
  if (!bytes) {
    await db.delete(videoThumbnail).where(and(eq(videoThumbnail.id, address.id), eq(videoThumbnail.storageKey, row.key)));
    return null;
  }
  return { notModified: false, bytes, sha256: row.sha, public: true };
}
