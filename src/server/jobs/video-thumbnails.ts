// videos.thumbnails (docs/adr/0102-video-thumbnails.md): after a profile's videos change, and every
// hour, the worker fetches the thumbnails that are missing and deletes those no profile links any
// more (src/server/services/video-thumbnails.ts), then drops the cached videos of the profiles that
// got a picture. Idempotent. Logs carry counts only (plan §6.4).

import type { JobWithMetadata } from 'pg-boss';

import { personTag } from '../cache-tags';
import type { Database } from '../db';
import { refreshVideoThumbnails } from '../services/video-thumbnails';
import { failureCode, postRevalidate, type RevalidateCall } from './lineage-recompute';
import { type JobData, QUEUE } from './queues';

export function videoThumbnailsHandler(db: Database, log: (line: string) => void, revalidate: RevalidateCall = postRevalidate, refresh: typeof refreshVideoThumbnails = refreshVideoThumbnails) {
  return async (jobs: JobWithMetadata<JobData[typeof QUEUE.videosThumbnails]>[]): Promise<void> => {
    // The jobs carry nothing: one pass answers every job of the batch.
    const job = jobs[0];
    // VIDEO_THUMBNAILS=off (.env.example): a server or a test run that must not reach the providers.
    if (!job || process.env.VIDEO_THUMBNAILS === 'off') return;
    try {
      const pass = await refresh(db);
      log(`${QUEUE.videosThumbnails}: stored ${pass.stored}, without a picture ${pass.missing}, failed ${pass.failed}, deleted ${pass.deleted}`);
      if (pass.personIds.length > 0) await revalidate(pass.personIds.map(personTag));
    } catch (error) {
      const code = failureCode(error);
      log(`${QUEUE.videosThumbnails}: job ${job.id}: attempt ${job.retryCount + 1} of ${job.retryLimit + 1} failed (${code})`);
      throw new Error(`${QUEUE.videosThumbnails} failed: ${code}`);
    }
  };
}
