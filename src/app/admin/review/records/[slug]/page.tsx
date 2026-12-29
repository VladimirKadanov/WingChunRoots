// /admin/review/records/<slug> (milestone M10a, In scope 5; plan §6.6): the archival edit of a
// record kept by the platform or unclaimed. An archivist or (M26) an administrator edits it (archive.update): the name
// in Latin letters, the name in its own script, the life status and the English biography, with a
// required reason and optional evidence, kept in the audit row person.update (reason, evidence_ids).
// Other reviewers read the record and are told who edits it; a record kept by its owner is never
// edited here. A non-staff account sees the explicit denied state. Reads the session.
//
// M10b: the record's established links, each with "Set in arbitration" for a moderator or an
// administrator (/admin/review/arbitrate/<relationship id>; DEFAULT D19).

import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { NameText } from '@/components/account/person-names';
import { getAdminT } from '@/components/admin/i18n/server';
import type { AdminT } from '@/components/admin/i18n/translate';
import { LoadError } from '@/components/account/load-error';
import { reviewLoadError } from '@/app/admin/review/load-error-text';
import { PageRedirect } from '@/components/account/page-redirect';
import { confirmFirst } from '@/components/confirm/confirm-first';
import { KeepTyped } from '@/components/forms/keep-typed';
import { OutcomeNote } from '@/components/relationships/parts';
import { formatSize } from '@/lib/file-size';
import { guardRoute } from '@/server/auth/web';
import { readFormResult } from '@/server/forms/flash';
import { pageRead, rpcErrorCode } from '@/server/rpc/form';
import { serverClient } from '@/server/rpc/server';
import { ARCHIVE_FORM, RESTORE_FORM, TAKEDOWN_FORM } from '../../form-ids';
import { RECORD_PART_END_FORM, RECORD_PHOTO_ADD_FORM, RECORD_PHOTO_PROFILE_FORM, RECORD_PHOTO_REMOVE_FORM, RECORD_PUBLISH_FORM, RECORD_RANKS_FORM, RECORD_TEACHER_UNKNOWN_FORM, RECORD_VIDEOS_FORM, RECORD_WORKS_PREFIX } from '../../../archive/form-ids';
import { PhotosSection, PublishSection, RanksSection, TeacherUnknownSection, VideosSection } from './record-extras';
import { addRecordWorkAction, linkRecordWorkAuthorAction, saveRecordWorkAction, tieRecordWorkAction, untieRecordWorkAction } from '../../../archive/record-actions';
import { PartsSection } from './record-parts';
import { BibliographyEditor } from '@/components/bibliography/bibliography-editor';
import { addFormId, authorFormId, editFormId, SEARCH_PARAM, tieFormId, untieFormId } from '@/components/bibliography/form-ids';
import type { FormState } from '@/lib/form-state';
import { ArchiveForm } from '../../record-forms';
import { TakeDownForm } from '../../take-down-form';
import { translateState } from '../../text';
import { loadErrorWords } from '@/components/admin/i18n/load-error-words';

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getAdminT();
  return { title: t('Archival record'), robots: { index: false } };
}

type Params = Promise<{ slug: string }>;
type Search = Promise<Record<string, string | string[] | undefined>>;

/** A read that answers 404 (or a malformed address): 'missing', for the page's own not-found state. */
async function orMissing<T>(read: Promise<T>): Promise<T | 'missing'> {
  try {
    return await read;
  } catch (error) {
    if (rpcErrorCode(error) === 'NOT_FOUND' || rpcErrorCode(error) === 'BAD_REQUEST') return 'missing';
    throw error;
  }
}

const SLUG = /^[a-z0-9-]{1,120}$/;

function Frame({ t, archive, children }: { t: AdminT; archive?: boolean; children: ReactNode }) {
  return (
    <div className="mx-auto max-w-content px-page pt-6 pb-10 md:pt-11 md:pb-14">
      <div className="max-w-[46rem]">
        <p className="eyebrow">
          {/* Walkthrough 2026-12-11 (ADR 0093): an archive editor came from the archive, and goes back there. */}
          {archive ? (
            <Link href="/admin/archive/people" className="link inline-flex min-h-11 items-center" data-testid="record-back">
              {t('Archive: people and records')}
            </Link>
          ) : (
            <Link href="/admin/review" className="link inline-flex min-h-11 items-center">
              {t('Review queue')}
            </Link>
          )}
        </p>
        {children}
      </div>
    </div>
  );
}

export default async function ArchiveRecordPage({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { slug } = await params;
  const query = await searchParams;
  const path = SLUG.test(slug) ? `/admin/review/records/${slug}` : '/admin/review';
  const guard = await guardRoute('/admin/review', path);
  const t = await getAdminT();
  if (guard.redirectTo) return <PageRedirect to={guard.redirectTo} />;
  if (guard.forbidden) {
    return (
      <Frame t={t}>
        <h1 className="mt-2 font-display text-feature">{t('Not available')}</h1>
        <p className="mt-3 max-w-[56ch] text-fg-muted" data-testid="review-denied">
          {t("You don't have access to the review queue. It is available to archivists, moderators and administrators.")}
        </p>
      </Frame>
    );
  }
  const record = await pageRead(orMissing(serverClient(await headers(), guard.principal).archive.get({ slug })));
  if (record === 'missing') {
    return (
      <Frame t={t}>
        <h1 className="mt-2 font-display text-feature">{t('No such record')}</h1>
        <p className="mt-3 max-w-[56ch] text-fg-muted">{t("No record has this address. Check the part after /people/ in the profile's address.")}</p>
      </Frame>
    );
  }
  if (!record) return <LoadError words={loadErrorWords(t)} {...reviewLoadError(t)} retryHref={path} />;
  const translated = (state: Awaited<ReturnType<typeof readFormResult>>) => (state ? translateState(t, state) : state);
  const initial = translated(await readFormResult(ARCHIVE_FORM, query.outcome));
  const takeDownResult = translated(await readFormResult(TAKEDOWN_FORM, query.outcome));
  const restoreResult = translated(await readFormResult(RESTORE_FORM, query.outcome));
  const done =
    query.done === 'saved'
      ? t('The record is saved. The change and its reason are in the audit log.')
      : query.done === 'unchanged'
        ? t('Nothing changed, so nothing was saved.')
        : query.done === 'taken-down'
          ? t('The record is off the public pages. Your reason is in the audit log, and the owner, if there is one, was sent it.')
          : query.done === 'restored'
            ? t('The record is back. The change and your reason are in the audit log, and the owner, if there is one, was told.')
            : query.done === 'published'
              ? t('The record is on the public pages now: its profile, photos, videos and biography.')
              : query.done === 'photo-added'
                ? t('The photo is added.')
                : query.done === 'profile-photo'
                  ? t('That photo is the profile photo now.')
                  : query.done === 'photo-adjusted'
                    ? t('The visible part of the profile photo is saved.')
                  : query.done === 'photo-removed'
                    ? t('The photo is removed. Your reason is in the audit log.')
                    : query.done === 'videos-saved'
                      ? t('The videos are saved.')
                      : query.done === 'ranks-saved'
                        ? t('The ranks are saved.')
                        : query.done === 'part-ended'
                          ? t('The part is ended and off both profiles. Your reason is kept.')
                          : query.done === 'teacher-unknown'
                            ? t('Saved: the teacher is not known. The profile and the lineage view say so.')
                            : query.done === 'teacher-unknown-cleared'
                              ? t('The mark is cleared.')
                              : query.done === 'work-added'
                                ? t('The work is added to the catalogue and to this record.')
                                : query.done === 'work-added-no-cover'
                                  ? t('The work is added to the catalogue and to this record, but its cover picture could not be used. Open Change under the work to choose another picture.')
                                : query.done === 'author-linked'
                                  ? t('The profile is linked as the author. The work shows on it too.')
                                : query.done === 'work-saved'
                                  ? t('The work is saved.')
                                  : query.done === 'work-tied'
                                    ? t('The work is added to this record.')
                                    : query.done === 'work-untied'
                                      ? t('The work is off this record. It stays in the catalogue.')
                                      : null;
  // Owner feedback 2026-12-11 (ADR 0092): the archive's own parts of the record, for its editors.
  const media = record.editable ? await pageRead(orMissing(serverClient(await headers(), guard.principal).archiveEditor.media({ slug: record.slug }))) : null;
  const archiveMedia = media && media !== 'missing' && media.editable ? media : null;
  // Tester feedback 2026-12-12 (ADR 0094): the ranks the archive records on it.
  const ranks = archiveMedia ? await pageRead(orMissing(serverClient(await headers(), guard.principal).archiveEditor.ranks({ slug: record.slug }))) : null;
  const archiveRanks = ranks && ranks !== 'missing' && ranks.editable ? ranks : null;
  const ranksResult = await readFormResult(RECORD_RANKS_FORM, query.outcome);
  // Tester feedback 2026-12-16 (ADR 0098): "Teacher not known".
  const unknownRead = archiveMedia ? await pageRead(orMissing(serverClient(await headers(), guard.principal).archiveEditor.teacherUnknown({ slug: record.slug }))) : null;
  const teacherUnknown = unknownRead && unknownRead !== 'missing' && unknownRead.editable ? unknownRead : null;
  const teacherUnknownResult = await readFormResult(RECORD_TEACHER_UNKNOWN_FORM, query.outcome);
  const publishResult = translated(await readFormResult(RECORD_PUBLISH_FORM, query.outcome));
  const photoResults = {
    add: translated(await readFormResult(RECORD_PHOTO_ADD_FORM, query.outcome)),
    profile: translated(await readFormResult(RECORD_PHOTO_PROFILE_FORM, query.outcome)),
    remove: null as Awaited<ReturnType<typeof readFormResult>>,
    removeId: null as string | null,
  };
  for (const photo of archiveMedia?.photos ?? []) {
    const result = translated(await readFormResult(`${RECORD_PHOTO_REMOVE_FORM}-${photo.id}`, query.outcome));
    if (result) {
      photoResults.remove = result;
      photoResults.removeId = photo.id;
    }
  }
  const videosResult = await readFormResult(RECORD_VIDEOS_FORM, query.outcome);
  // ADR 0095: the parts of the system the record learned and taught, apart from the lineage.
  const partsRead = record.editable ? await pageRead(orMissing(serverClient(await headers(), guard.principal).archiveEditor.parts({ slug: record.slug }))) : null;
  const parts = partsRead && partsRead !== 'missing' ? partsRead.parts : [];
  const partResults = new Map<string, NonNullable<Awaited<ReturnType<typeof readFormResult>>>>();
  for (const part of parts) {
    const result = translated(await readFormResult(`${RECORD_PART_END_FORM}-${part.id}`, query.outcome));
    if (result) partResults.set(part.id, result);
  }
  // ADR 0100: the books and articles of the record, and the catalogue search.
  const worksRead = archiveMedia ? await pageRead(orMissing(serverClient(await headers(), guard.principal).archiveEditor.bibliography({ slug: record.slug }))) : null;
  const works = worksRead && worksRead !== 'missing' && worksRead.editable ? worksRead : null;
  const worksQuery = typeof query[SEARCH_PARAM] === 'string' ? query[SEARCH_PARAM].slice(0, 200) : '';
  const worksHits = works && worksQuery.trim() ? ((await pageRead(serverClient(await headers(), guard.principal).bibliography.search({ q: worksQuery, personId: works.personId })))?.hits ?? []) : null;
  const worksStates = new Map<string, FormState>();
  if (works) {
    const ids = [
      addFormId(RECORD_WORKS_PREFIX),
      ...works.works.flatMap((w) => [editFormId(RECORD_WORKS_PREFIX, w.id), untieFormId(RECORD_WORKS_PREFIX, w.id), ...w.authorMatches.map((m) => authorFormId(RECORD_WORKS_PREFIX, w.id, m.person.id))]),
      ...(worksHits ?? []).map((h) => tieFormId(RECORD_WORKS_PREFIX, h.id)),
    ];
    for (const id of ids) {
      const result = await readFormResult(id, query.outcome);
      if (result) worksStates.set(id, result);
    }
  }
  const showPublish = archiveMedia !== null && record.visibility !== 'public' && !record.takeDown.held;

  return (
    <Frame t={t} archive={record.editable}>
      <h1 className="mt-2 font-display text-feature">
        <NameText name={{ value: record.primaryName || record.slug, lang: 'und-Latn' }} />
      </h1>
      <p className="mt-3 flex flex-wrap gap-x-3 text-ui text-fg-muted" data-testid="record-facts">
        <span>{record.kind === 'historical' ? t('Historical record') : t('Record')}</span>
        <span>{record.stewardship === 'self' ? t('Kept by its owner') : record.stewardship === 'platform' ? t('Kept by the platform') : t('Kept by nobody (unclaimed)')}</span>
        <span>{record.takeDown.held ? t('Taken down by staff') : record.visibility === 'public' ? t('Public') : t('Not public')}</span>
      </p>
      {/* It takes the focus (OutcomeNote, the M09 pattern; M10a review, screens-5). Keyed by `n`, new
          for every save (actions.ts doneAt): a second save mounts a new note, which takes the focus. */}
      {done ? (
        <div key={`${String(query.done)}-${String(query.n)}`} className="mt-5">
          <OutcomeNote testId="record-outcome">{done}</OutcomeNote>
        </div>
      ) : null}
      {/* Each part of the page is saved on its own: what is typed in the others stays (walkthrough 2026-12-27). */}
      {record.editable ? <KeepTyped stamp={`${String(query.n)}-${String(query.outcome)}`} note={t('What you typed in the other parts of this page is still there. It is not saved yet.')} /> : null}
      <div className="mt-8 grid gap-8">
        {showPublish ? <PublishSection t={t} record={record} state={publishResult} /> : null}
        {record.editable ? (
          <ArchiveForm record={{ ...record, scripts: record.scripts.map((script) => ({ ...script, label: t(script.label) })) }} initial={initial} admin={guard.principal?.user.role === 'admin'} />
        ) : (
          <p className="max-w-[60ch] rounded-sm bg-surface-2 px-4 py-4 text-ui" data-testid="archive-refusal">
            {record.refusal ? t(record.refusal) : null}
          </p>
        )}
        {teacherUnknown ? <TeacherUnknownSection t={t} view={teacherUnknown} state={teacherUnknownResult} /> : null}
        {archiveRanks ? <RanksSection t={t} ranks={archiveRanks} state={ranksResult} /> : null}
        {archiveMedia ? <PhotosSection t={t} media={archiveMedia} results={photoResults} /> : null}
        {archiveMedia ? <VideosSection t={t} media={archiveMedia} state={videosResult} /> : null}
        {works ? (
          <BibliographyEditor
            t={t}
            locale={t.locale}
            view={works}
            forms={{ prefix: RECORD_WORKS_PREFIX, page: `/admin/review/records/${record.slug}`, add: addRecordWorkAction, save: saveRecordWorkAction, tie: tieRecordWorkAction, untie: untieRecordWorkAction, linkAuthor: linkRecordWorkAuthorAction }}
            states={worksStates}
            query={worksQuery}
            hits={worksHits}
            done={null}
            headingClassName="font-display text-2xl"
          />
        ) : null}
        {record.files.length > 0 ? (
          <section aria-labelledby="record-evidence" className="grid gap-2">
            <h2 id="record-evidence" className="font-display text-2xl">
              {t('Linked evidence')}
            </h2>
            <ul className="grid gap-1" data-testid="record-files">
              {record.files.map((file) => (
                <li key={file.id} className="flex flex-wrap items-baseline gap-x-2">
                  {file.href ? (
                    <a href={file.href} className="link inline-flex min-h-11 items-center" translate="no">
                      {file.name ?? t('{kind} file', { kind: t(file.kindLabel) })}
                    </a>
                  ) : (
                    <span translate="no">{file.name ?? t('{kind} file', { kind: t(file.kindLabel) })}</span>
                  )}
                  <span className="text-sm text-fg-muted">
                    {t(file.kindLabel)} · {formatSize(file.sizeBytes)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {record.relationships.length > 0 ? (
          <section aria-labelledby="record-links" className="grid gap-2">
            <h2 id="record-links" className="font-display text-2xl">
              {t('Established links')}
            </h2>
            <ul className="grid gap-1" data-testid="record-links">
              {record.relationships.map((link) => (
                <li key={link.id} data-relationship={link.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border-subtle py-2">
                  <span className="text-sm text-fg-muted">{link.role === 'teacher' ? t('Student') : t('Teacher')}</span>
                  <NameText name={link.other.name} />
                  <span className="text-sm text-fg-muted">
                    {link.lineageName} · {link.status === 'verified' ? t('Verified') : t('In arbitration')}
                  </span>
                  {record.canArbitrate && link.status === 'verified' ? (
                    <Link href={`/admin/review/arbitrate/${link.id}`} className="link inline-flex min-h-11 items-center">
                      {t('Set in arbitration')}
                    </Link>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {parts.length > 0 ? <PartsSection t={t} slug={record.slug} parts={parts} results={partResults} /> : null}
        {/* Walkthrough 2026-12-11 (ADR 0093): last, and only for a record that is shown or held. */}
        {record.takeDown.held || (record.takeDown.allowed && record.visibility === 'public') ? (
          <section aria-labelledby="record-public" className="grid gap-2">
            <h2 id="record-public" className="font-display text-2xl">
              {t('Public pages')}
            </h2>
            <p className="max-w-[60ch] text-ui" data-testid="takedown-state">
              {record.takeDown.held ? (
                <>
                  <span className="font-semibold">{t('Taken down by staff.')}</span>{' '}
                  {t('The record is off every public page; its owner and the people at the other end of its links still see it.')}
                  {record.takeDown.reason ? <span className="block whitespace-pre-line text-fg-muted">{t('Reason: {reason}', { reason: record.takeDown.reason })}</span> : null}
                </>
              ) : (
                <>{t('The record is shown as its visibility says. A moderator or an administrator can take it off every public page, with a reason, and put it back.')}</>
              )}
            </p>
            {record.takeDown.allowed ? (
              <div className="max-w-[40rem]" {...(record.takeDown.held ? {} : confirmFirst({ title: t('Take this profile off the public pages?'), text: t('It leaves every public page at once. The owner reads your reason. Staff can put it back.'), yes: t('Take it down'), no: t('Go back') }))}>
                <TakeDownForm personId={record.id} slug={record.slug} held={record.takeDown.held} initial={record.takeDown.held ? restoreResult : takeDownResult} />
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    </Frame>
  );
}
