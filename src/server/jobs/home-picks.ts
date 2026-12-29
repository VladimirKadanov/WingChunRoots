// home.picks (docs/adr/0107-home-daily-picks.md): on the worker's start and every hour, the home
// page's lineage, Sifu and student of the day (src/server/services/home-draw.ts), then the cached
// home page data is dropped when a pick changed. Idempotent. Logs carry counts only (plan §6.4).

import type { JobWithMetadata } from 'pg-boss';

import { HOME_PICKS_TAG } from '../cache-tags';
import type { Database } from '../db';
import { ensureDailyPicks } from '../services/home-draw';
import { failureCode, postRevalidate, type RevalidateCall } from './lineage-recompute';
import { type JobData, QUEUE } from './queues';

export function homePicksHandler(db: Database, log: (line: string) => void, revalidate: RevalidateCall = postRevalidate) {
  return async (jobs: JobWithMetadata<JobData[typeof QUEUE.homePicks]>[]): Promise<void> => {
    // The jobs carry nothing: one pass answers every job of the batch.
    const job = jobs[0];
    if (!job) return;
    try {
      const { changed } = await ensureDailyPicks(db);
      log(`${QUEUE.homePicks}: ${changed} pick(s) changed`);
      // A retry may follow an attempt that wrote the picks and failed to drop the cache.
      if (changed > 0 || job.retryCount > 0) await revalidate([HOME_PICKS_TAG]);
    } catch (error) {
      const code = failureCode(error);
      log(`${QUEUE.homePicks}: job ${job.id}: attempt ${job.retryCount + 1} of ${job.retryLimit + 1} failed (${code})`);
      throw new Error(`${QUEUE.homePicks} failed: ${code}`);
    }
  };
}
