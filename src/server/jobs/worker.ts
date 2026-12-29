// The worker (plan §6.1; milestone M01b, In scope 2): creates the queues, registers the handlers
// and the schedules on a pg-boss instance that connects as app_rw. src/worker.ts runs it as its own
// process; the integration tests run it in-process.
//
// Logs carry job and delivery ids and counts, never an address, a name or template data (plan §6.4).

import { eq } from 'drizzle-orm';
import type { JobWithMetadata, PgBoss, WorkOptions } from 'pg-boss';

import type { Database } from '../db';
import { emailDelivery } from '../db/schema';
import { describeError, MailBusyError, MailInputError } from '../mail/mailer';
import { SealError } from '../mail/seal';
import type { Mailer } from '../mail/types';
import { rebuildAllKeys } from '../search/store';
import { expireOrganizationImports, purgeExpiredEmailAddresses, purgeExpiredNamingInvites, purgeExpiredSessions, purgeOldNotifications, purgeOldTrialData, purgeUnconfirmedAccounts } from '../services/retention';
import { closeStaleTrialInquiries, nullOldIpHmacs, purgeEndedClaimData, purgeThirdPartyRecords, redactOldRevisions } from '../services/retention-records';
import { logger } from '../log';
import { TemplateDataError } from '../templates/email';
import { eventsNotifyHandler } from './event-notify';
import { lineageRecomputeHandler, postRevalidate } from './lineage-recompute';
import { startHeartbeat } from './heartbeat';
import { purgeIdentityVideos, sweepIdentityReports } from '../services/identity-reports';
import { billingEventHandler, billingGraceHandler } from './billing';
import { planExpiryHandler } from './plan-expiry';
import { schoolActivityHandler } from './school-activity';
import { familyDigestHandler } from './family-digest';
import { videoThumbnailsHandler } from './video-thumbnails';
import { homePicksHandler } from './home-picks';
import { jobTemplateData, jobUnsubscribe } from './outbox';
import { type EmailSendJob, ensureQueues, type JobData, QUEUE, type QueueName, type QueueOptions, SCHEDULES } from './queues';

export interface WorkerOptions {
  /** A pg-boss instance from createBoss({ kind: 'worker' }), not started. */
  boss: PgBoss;
  /** The app_rw database. */
  db: Database;
  mailer: Mailer;
  /** Per-queue option overrides (tests: short retry delays). */
  queueOptions?: Partial<Record<QueueName, Partial<QueueOptions>>>;
  /** How often idle handlers look for jobs, in seconds (pg-boss minimum 0.5; default 2). */
  pollingIntervalSeconds?: number;
  /** Register the recurring jobs (default true). */
  schedules?: boolean;
  /** Write the worker's heartbeat (system_heartbeat; review 2026-11-13). Default true. */
  heartbeat?: boolean;
  log?: (line: string) => void;
}

export interface RunningWorker {
  boss: PgBoss;
  stop(): Promise<void>;
}

/** Handles email.send jobs: one delivery each, retried by pg-boss until the queue's retryLimit. */
export function emailSendHandler(db: Database, mailer: Mailer, log: (line: string) => void) {
  return async (jobs: JobWithMetadata<EmailSendJob>[]): Promise<void> => {
    for (const job of jobs) {
      const { deliveryId } = job.data;
      const [row] = await db.select().from(emailDelivery).where(eq(emailDelivery.id, deliveryId));
      if (!row) {
        // db:seed or a reset removed it; nothing left to send.
        log(`${QUEUE.emailSend}: job ${job.id}: delivery ${deliveryId} no longer exists`);
        continue;
      }
      if (row.status !== 'queued' || row.toEmail === null) {
        log(`${QUEUE.emailSend}: job ${job.id}: delivery ${row.id} is already ${row.status}`);
        continue;
      }
      let data: unknown;
      let unsubscribe: ReturnType<typeof jobUnsubscribe>;
      try {
        data = jobTemplateData(job.data);
        unsubscribe = jobUnsubscribe(job.data);
      } catch (error) {
        if (!(error instanceof SealError)) throw error;
        // Another MAIL_SEAL_KEY or a changed payload: retrying cannot help.
        await mailer.markFailed(row.id, error.message);
        log(`${QUEUE.emailSend}: job ${job.id}: delivery ${row.id} failed permanently (${error.name})`);
        continue;
      }
      try {
        const result = await mailer.send({
          template: row.template as never,
          to: row.toEmail,
          data: data as never,
          idempotencyKey: row.idempotencyKey,
          userId: row.userId,
          ...(unsubscribe ? { unsubscribe } : {}),
        });
        log(`${QUEUE.emailSend}: job ${job.id}: delivery ${result.deliveryId} ${result.status}${result.duplicate ? ' (already decided)' : ''}`);
      } catch (error) {
        if (error instanceof MailInputError || error instanceof TemplateDataError) {
          // Permanent: retrying cannot help.
          await mailer.markFailed(row.id, describeError(error));
          log(`${QUEUE.emailSend}: job ${job.id}: delivery ${row.id} failed permanently (${error.name})`);
          continue;
        }
        const last = job.retryCount >= job.retryLimit;
        if (last && !(error instanceof MailBusyError)) await mailer.markFailed(row.id, describeError(error));
        log(
          `${QUEUE.emailSend}: job ${job.id}: delivery ${row.id} attempt ${job.retryCount + 1} of ${job.retryLimit + 1} failed` +
            (last ? '; no attempts left' : '; will retry'),
        );
        throw error;
      }
    }
  };
}

/** Dead letters of email.send: the last attempt failed or expired. */
export function emailSendFailedHandler(mailer: Mailer, log: (line: string) => void) {
  return async (jobs: JobWithMetadata<EmailSendJob>[]): Promise<void> => {
    for (const job of jobs) {
      const changed = await mailer.markFailed(job.data.deliveryId, 'no attempts left');
      if (changed) log(`${QUEUE.emailSendFailed}: delivery ${job.data.deliveryId} marked failed`);
    }
  };
}

/** What a log line may say about an error: its SQLSTATE, or else the error's name (plan §6.4). */
function failureCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return `database error ${code}`;
  return error instanceof Error ? error.name : 'unknown error';
}

/**
 * Handles retention.purge. A failure is logged, because pg-boss does not log a failed handler, and
 * rethrown as an error that carries only its code: pg-boss stores the thrown error with the job, and
 * a database message can quote row values (addresses).
 */
export function retentionPurgeHandler(db: Database, log: (line: string) => void) {
  return async (jobs: JobWithMetadata<JobData[typeof QUEUE.retentionPurge]>[]): Promise<void> => {
    for (const job of jobs) {
      // Each step runs even when another fails (review 2026-11, docs/adr/0032-retention-and-withdrawal.md): a
      // step that fails every night (an object store that does not answer, a broken old row) must not keep
      // the others from running, and the retention periods are promises. The first failure is rethrown at
      // the end, so that pg-boss retries the job; every step can run twice.
      let firstFailure: unknown = null;
      const step = async (name: string, run: () => Promise<string>): Promise<void> => {
        try {
          log(`${QUEUE.retentionPurge}: ${await run()}`);
        } catch (error) {
          log(`${QUEUE.retentionPurge}: step ${name} failed (${failureCode(error)})`);
          firstFailure ??= error;
        }
      };
      await step('addresses', async () => {
        const result = await purgeExpiredEmailAddresses(db);
        return `erased ${result.emailDeliveries} delivery address(es), ${result.invitations} invitation address(es)`;
      });
      await step('sign-in data', async () => {
        const signIn = await purgeExpiredSessions(db);
        return `deleted ${signIn.sessions} expired session(s), ${signIn.verifications} expired verification value(s), ${signIn.throttles} expired throttle row(s)`;
      });
      await step('unconfirmed accounts', async () => {
        const unconfirmed = await purgeUnconfirmedAccounts(db);
        return `deleted ${unconfirmed.accounts} unconfirmed account(s), kept ${unconfirmed.kept} still referred to`;
      });
      // M18 (DEFAULT M18, question 3): read notices after 180 days, unread ones after 365.
      await step('notifications', async () => {
        const notices = await purgeOldNotifications(db);
        return `deleted ${notices.notifications} old notification(s)`;
      });
      // M21: closed trial lesson inquiries after 365 days, school counters after 400.
      await step('trial data', async () => {
        const trial = await purgeOldTrialData(db);
        return `deleted ${trial.inquiries} closed trial lesson request(s), ${trial.counters} old school counter(s)`;
      });
      // M24: organization import previews past their 24 hours (their rows' data cleared).
      await step('organization imports', async () => {
        const imports = await expireOrganizationImports(db);
        return `ended ${imports.imports} expired organization import preview(s)`;
      });
      // Review 2026-11-13 (ADR 0088): administrator invitations past their 14 days.
      await step('administrator invitations', async () => {
        const n = await purgeExpiredNamingInvites(db);
        return `deleted ${n} expired administrator invitation(s)`;
      });
      // Review 2026-11: third-party records, ended claims, revisions, ip_hmac and unanswered trial requests.
      await step('third-party records', async () => {
        const r = await purgeThirdPartyRecords(db);
        return `deleted ${r.deleted} and removed ${r.removed} third-party record(s), withdrew ${r.requestsWithdrawn} request(s) waiting for them`;
      });
      await step('ended claims', async () => {
        const r = await purgeEndedClaimData(db);
        return `set the retention of ${r.stamped} evidence file(s), deleted ${r.files} (${r.failed} not deleted), removed the text of ${r.notes} review note(s)`;
      });
      await step('record revisions', async () => {
        const r = await redactOldRevisions(db);
        return `redacted the text of ${r.revisions} old record revision(s)`;
      });
      await step('ip_hmac', async () => {
        const r = await nullOldIpHmacs(db);
        return `removed ${r.audit} old audit ip_hmac value(s), ${r.sessions} old session value(s)`;
      });
      // ADR 0089: impersonation reports whose proof is overdue, holds past 30 days, videos past theirs.
      await step('impersonation reports', async () => {
        const swept = await sweepIdentityReports(db);
        const videos = await purgeIdentityVideos(db);
        if (swept.tags.length > 0) await postRevalidate(swept.tags);
        return `closed ${swept.closed} impersonation report(s) without proof, lifted ${swept.lifted} hold(s), deleted ${videos.files} video(s) (${videos.failed} not deleted)`;
      });
      await step('open trial requests', async () => {
        const r = await closeStaleTrialInquiries(db);
        return `closed and scrubbed ${r.stale} unanswered and ${r.schoolGone} orphaned trial lesson request(s)`;
      });
      if (firstFailure !== null) {
        const code = failureCode(firstFailure);
        const last = job.retryCount >= job.retryLimit;
        log(
          `${QUEUE.retentionPurge}: job ${job.id}: attempt ${job.retryCount + 1} of ${job.retryLimit + 1} failed (${code})` +
            (last ? '; no attempts left, the addresses stay until the next run' : '; will retry'),
        );
        throw new Error(`${QUEUE.retentionPurge} failed: ${code}`);
      }
    }
  };
}

/**
 * Handles search.keys.rebuild (M07): rewrites the search keys of every person. Logs counts only;
 * a failure is rethrown with its code alone, like retention.purge, since a message could quote a name.
 */
export function searchKeysRebuildHandler(db: Database, log: (line: string) => void) {
  return async (jobs: JobWithMetadata<JobData[typeof QUEUE.searchKeysRebuild]>[]): Promise<void> => {
    // The jobs carry nothing: one rebuild answers every job of the batch.
    const job = jobs[0];
    if (!job) return;
    try {
      const result = await rebuildAllKeys(db);
      log(`${QUEUE.searchKeysRebuild}: wrote ${result.keys} key(s) for ${result.persons} person(s)`);
    } catch (error) {
      const code = failureCode(error);
      log(`${QUEUE.searchKeysRebuild}: job ${job.id}: attempt ${job.retryCount + 1} of ${job.retryLimit + 1} failed (${code})`);
      throw new Error(`${QUEUE.searchKeysRebuild} failed: ${code}`);
    }
  };
}

/** Starts pg-boss, the queues, the handlers and the schedules. */
export async function startWorker(options: WorkerOptions): Promise<RunningWorker> {
  const { boss, db, mailer, queueOptions, pollingIntervalSeconds = 2, schedules = true, heartbeat = true } = options;
  const log = options.log ?? ((line: string) => logger().info(line));

  await boss.start();
  await ensureQueues(boss, queueOptions);

  const work: WorkOptions & { includeMetadata: true } = { includeMetadata: true, pollingIntervalSeconds };
  await boss.work(QUEUE.emailSend, { ...work, localConcurrency: 2 }, emailSendHandler(db, mailer, log));
  await boss.work(QUEUE.emailSendFailed, work, emailSendFailedHandler(mailer, log));
  await boss.work(QUEUE.retentionPurge, work, retentionPurgeHandler(db, log));
  await boss.work(QUEUE.searchKeysRebuild, work, searchKeysRebuildHandler(db, log));
  // M09: lineage_membership and the public cache after an approval.
  await boss.work(QUEUE.lineageRecompute, work, lineageRecomputeHandler(db, log));
  // M17: the dashboard notices of a published or cancelled event.
  await boss.work(QUEUE.eventsNotify, work, eventsNotifyHandler(db, log, boss));
  // M18: the notices of plans that end soon or have ended.
  await boss.work(QUEUE.plansExpiry, work, planExpiryHandler(db, log, boss));
  // M20: the activity check of the listed schools (DEFAULT D17, D18).
  await boss.work(QUEUE.schoolsActivity, work, schoolActivityHandler(db, log, boss));
  // M22: the provider events of a subscription in test mode, and the end of a grace period.
  await boss.work(QUEUE.billingEvent, work, billingEventHandler(db, log, boss));
  await boss.work(QUEUE.billingGrace, work, billingGraceHandler(db, log, boss));
  // ADR 0048: the weekly digest of the kung fu family.
  await boss.work(QUEUE.familyDigest, work, familyDigestHandler(db, log, boss));
  // ADR 0102: the thumbnails of the profile videos.
  await boss.work(QUEUE.videosThumbnails, work, videoThumbnailsHandler(db, log));
  // ADR 0107: the home page's picks of the day.
  await boss.work(QUEUE.homePicks, work, homePicksHandler(db, log));

  if (schedules) {
    for (const { queue, cron } of SCHEDULES) await boss.schedule(queue, cron, null, { tz: 'UTC', missed: 'once' });
    // ADR 0107: a new installation has its picks at once, not at the next full hour.
    await boss.send(QUEUE.homePicks, {});
  }

  // Review 2026-11-13 (ops M3): /healthz/deep and /admin/system notice a stopped worker by its beat.
  const stopBeat = heartbeat ? startHeartbeat(db) : () => undefined;

  return {
    boss,
    async stop() {
      stopBeat();
      await boss.stop({ graceful: true, timeout: 30_000 });
    },
  };
}
