// The record page's parts for the staff who keep the archive (owner feedback 2026-12-11,
// docs/adr/0092-archive-records-public.md): "Show on the public pages" for a historical record that
// has no link yet, and its photos and videos, which no plan limits (a record without an owner has
// no plan), and its ranks (tester feedback 2026-12-12, ADR 0094). Server Components posting to thin Server Actions (src/app/admin/archive/record-actions.ts);
// every answer comes back through the page (keepFormResult). The photo upload is sent by the
// uploader's script to archiveEditor.addPhoto (a photo can be larger than a Server Action's body);
// without JavaScript the form posts to the Server Action.

import Link from 'next/link';

import type { AdminT } from '@/components/admin/i18n/translate';
import { FormMessage, fieldClassName, TextField } from '@/components/account/fields';
import { TextAreaField } from '@/components/account/textarea-field';
import { confirmFirst } from '@/components/confirm/confirm-first';
import { buttonVariants } from '@/components/ui/button-variants';
import { cx } from '@/lib/cx';
import { PHOTO_CHANGED_MESSAGE, PHOTO_WRONG_TYPE_MESSAGE, photoTooLargeMessage } from '@/lib/photo-messages';
import { type FormState, fieldId, IDLE, messageId } from '@/lib/form-state';
import type { ArchiveMediaView } from '@/server/services/archive-media';
import type { ArchiveRanksView } from '@/server/services/archive-ranks';
import type { TeacherUnknownView } from '@/server/services/archive-teacher-unknown';
import { RECORD_PHOTO_ADD_FORM, RECORD_PHOTO_MAX_MB, RECORD_PHOTO_PROFILE_FORM, RECORD_PHOTO_REMOVE_FORM, RECORD_PUBLISH_FORM, RECORD_RANK_ROWS, RECORD_RANKS_FORM, RECORD_TEACHER_UNKNOWN_FORM, RECORD_VIDEO_ROWS, RECORD_VIDEOS_FORM } from '../../../archive/form-ids';
import { addRecordPhotoAction, publishRecordAction, removeRecordPhotoAction, saveRecordRanksAction, saveRecordTeacherUnknownAction, saveRecordVideosAction, setRecordProfilePhotoAction } from '../../../archive/record-actions';
import { RecordPhotoUploadSlot } from './record-photo-upload-slot';

const submit = buttonVariants({ variant: 'secondary', size: 'lg' });

/** "Show on the public pages": a record the archive keeps, not public yet, not taken down. */
export function PublishSection({
  t,
  record,
  state,
}: {
  t: AdminT;
  record: { id: string; slug: string; lifeStatus: 'living' | 'deceased' | 'unknown'; livingConsent: { consentFrom: 'person' | 'family' | 'admin'; recordedAt: string } | null };
  state: FormState | null;
}) {
  const form = RECORD_PUBLISH_FORM;
  return (
    <section aria-labelledby={`${form}-heading`} className="grid gap-3 rounded-sm border border-border-subtle p-4" data-testid="record-publish">
      <h2 id={`${form}-heading`} className="font-display text-2xl">
        {t('Show on the public pages')}
      </h2>
      {/* ADR 0098: a living person's record with the consent recorded when it was entered. */}
      {record.lifeStatus === 'living' && record.livingConsent ? (
        <p className="max-w-[60ch] text-ui" data-testid="record-consent">
          {record.livingConsent.consentFrom === 'person'
            ? t('Consent recorded: the person agreed to be listed.')
            : record.livingConsent.consentFrom === 'family'
              ? t('Consent recorded: their family agreed to the listing.')
              : t('Basis recorded: an administrator decided to list this living person.')}
        </p>
      ) : null}
      {record.lifeStatus === 'deceased' || (record.lifeStatus === 'living' && record.livingConsent) ? (
        <>
          <p className="max-w-[60ch] text-ui text-fg-muted">
            {t('This record is not public yet. Show it now, before its links are entered: its profile, photos, videos and biography appear on the public pages and in search.')}
          </p>
          <form id={form} action={publishRecordAction.bind(null, IDLE)} noValidate className="grid gap-4">
            <FormMessage form={form} state={state ?? IDLE} single />
            <input type="hidden" name="personId" value={record.id} />
            <input type="hidden" name="slug" value={record.slug} />
            <TextAreaField form={form} name="reason" label={t('Reason')} optional maxLength={2000} rows={2} hint={t('Optional. Kept in the audit log.')} state={state ?? IDLE} className="max-w-[40rem]" />
            <div>
              <button type="submit" className={buttonVariants({ variant: 'primary', size: 'lg' })} data-testid="record-publish-button">
                {t('Show on the public pages')}
              </button>
            </div>
          </form>
        </>
      ) : (
        <p className="max-w-[60ch] text-ui text-fg-muted">
          {t('Only the record of a person who has died, or of a living person entered with their consent, is shown before its links. Set the life status to “Deceased” below (with the reason), then show it here.')}
        </p>
      )}
    </section>
  );
}

/** The list whose photos the script opens in "Choose the visible part" (ADR 0103). */
const RECORD_PHOTO_LIST = 'record-photo-list';

/** The record's photos: the profile photo first in the order kept, "Use as the profile photo", "Remove photo", and the uploader. */
export function PhotosSection({ t, media, results }: { t: AdminT; media: ArchiveMediaView; results: { add: FormState | null; profile: FormState | null; remove: FormState | null; removeId: string | null } }) {
  return (
    <section aria-labelledby="record-photos-heading" className="grid gap-4" data-testid="record-photos">
      <h2 id="record-photos-heading" className="font-display text-2xl">
        {t('Photos')}
      </h2>
      <p className="max-w-[60ch] text-ui text-fg-muted">
        {t('{n} of {max} photos. The first photo becomes the profile photo. They show on the public profile once the record is public.', { n: t.num(media.photos.length), max: t.num(media.photoMax) })}
      </p>
      {results.profile?.status === 'error' ? <FormMessage form={RECORD_PHOTO_PROFILE_FORM} state={results.profile} single /> : null}
      {media.photos.length > 0 ? (
        <ul id={RECORD_PHOTO_LIST} className="grid gap-4 sm:grid-cols-2">
          {media.photos.map((photo) => {
            const removeForm = `${RECORD_PHOTO_REMOVE_FORM}-${photo.id}`;
            const removeState = results.removeId === photo.id ? results.remove : null;
            return (
              <li key={photo.id} className="grid content-start gap-2 border-b border-border-subtle pb-4" data-photo={photo.id}>
                {/* eslint-disable-next-line @next/next/no-img-element -- the photo routes serve WebP renditions; next/image is off (next.config.ts). */}
                <img src={photo.large} alt={photo.caption ?? ''} width={256} height={256} className="h-auto w-full max-w-64 rounded-sm bg-surface-2" loading="lazy" />
                {photo.caption ? <p className="text-sm">{photo.caption}</p> : null}
                {photo.takenYear !== null || photo.takenPlace ? <p className="text-sm text-fg-muted">{[photo.takenYear, photo.takenPlace].filter((part) => part !== null).join(' · ')}</p> : null}
                {/* ADR 0104: when and where it was taken and who is in it, on the photo's own page. */}
                <p>
                  <Link href={`/admin/archive/photos/${photo.id}`} prefetch={false} className="link inline-flex min-h-11 items-center" data-testid="record-photo-details">
                    {t('Caption, year, place and people')}
                    <span className="sr-only">{photo.caption ? `: ${photo.caption}` : null}</span>
                  </Link>
                </p>
                {photo.isProfile ? (
                  <>
                    <p className="text-sm font-semibold" data-testid="record-profile-photo">
                      {t('Profile photo')}
                    </p>
                    {/* ADR 0103: needs the script, which shows it (record-photo-uploader.tsx). */}
                    <button type="button" hidden data-photo-adjust={photo.id} className={cx(buttonVariants({ variant: 'secondary', size: 'sm' }), 'justify-self-start [&[hidden]]:hidden')} data-testid="record-photo-adjust">
                      {t('Adjust the visible part')}
                    </button>
                  </>
                ) : (
                  <form action={setRecordProfilePhotoAction.bind(null, IDLE)} data-photo-profile={photo.id}>
                    <input type="hidden" name="personId" value={media.personId} />
                    <input type="hidden" name="slug" value={media.slug} />
                    <input type="hidden" name="photoId" value={photo.id} />
                    <button type="submit" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
                      {t('Use as the profile photo')}
                    </button>
                  </form>
                )}
                <details open={removeState?.status === 'error' || undefined}>
                  <summary className="link inline-flex min-h-11 cursor-pointer items-center">{t('Remove photo')}</summary>
                  <form id={removeForm} action={removeRecordPhotoAction.bind(null, IDLE)} noValidate {...confirmFirst({ title: t('Remove this photo?'), text: t('Its files are deleted for good.'), yes: t('Remove photo'), no: t('Go back') })} className="mt-2 grid gap-3">
                    <FormMessage form={removeForm} state={removeState ?? IDLE} single />
                    <input type="hidden" name="slug" value={media.slug} />
                    <input type="hidden" name="photoId" value={photo.id} />
                    <TextAreaField form={removeForm} name="reason" label={t('Reason for removing this photo')} maxLength={1000} rows={2} hint={t("Required. Kept in the audit log. The photo's files are deleted.")} state={removeState ?? IDLE} />
                    <div>
                      <button type="submit" className={buttonVariants({ variant: 'danger', size: 'sm' })}>
                        {t('Remove photo')}
                      </button>
                    </div>
                  </form>
                </details>
              </li>
            );
          })}
        </ul>
      ) : null}
      {media.photos.length < media.photoMax ? <PlainPhotoForm t={t} personId={media.personId} slug={media.slug} state={results.add ?? IDLE} /> : null}
      <RecordPhotoUploadSlot
        formId={RECORD_PHOTO_ADD_FORM}
        listId={RECORD_PHOTO_LIST}
        photos={media.photos}
        personId={media.personId}
        slug={media.slug}
        maxBytes={RECORD_PHOTO_MAX_MB * 1024 * 1024}
        words={{
          choose: t('Choose a photo.'),
          tooLarge: t('This file is larger than {mb} MB. Choose a smaller copy.', { mb: RECORD_PHOTO_MAX_MB }),
          busy: t('Uploading…'),
          failed: t('That did not work. Try again.'),
          offline: t('The connection failed. Try again.'),
          messages: { [PHOTO_CHANGED_MESSAGE]: t(PHOTO_CHANGED_MESSAGE), [PHOTO_WRONG_TYPE_MESSAGE]: t(PHOTO_WRONG_TYPE_MESSAGE), [photoTooLargeMessage(RECORD_PHOTO_MAX_MB)]: t(photoTooLargeMessage(RECORD_PHOTO_MAX_MB)) },
          crop: {
            title: t('Choose the visible part'),
            hint: t('Drag the photo and zoom. The circle is the profile picture; the lineage cards show the whole square. Opening the picture still shows all of it.'),
            zoom: t('Zoom'),
            sliders: t('Move without dragging'),
            across: t('Left to right'),
            down: t('Top to bottom'),
            cancel: t('Cancel'),
            save: t('Save'),
            saving: t('Saving…'),
            close: t('Close'),
            offline: t('The connection failed. Try again.'),
          },
        }}
      />
    </section>
  );
}

/** The record's videos: YouTube or Vimeo addresses with a title each, in order; an empty row is left out. */
export function VideosSection({ t, media, state }: { t: AdminT; media: ArchiveMediaView; state: FormState | null }) {
  const form = RECORD_VIDEOS_FORM;
  const current = state ?? IDLE;
  const count = Math.min(RECORD_VIDEO_ROWS, Math.max(3, media.videos.length + 2));
  const rows = Array.from({ length: count }, (_, i) => ({
    title: current.values?.[`videos.${i}.title`] ?? media.videos[i]?.title ?? '',
    url: current.values?.[`videos.${i}.url`] ?? media.videos[i]?.url ?? '',
  }));
  const fields = current.status === 'error' ? (current.fields ?? {}) : {};
  const formError = current.status === 'error' ? (fields.videos ?? (Object.keys(fields).length === 0 ? current.message : null)) : null;
  return (
    <section aria-labelledby={`${form}-heading`} className="grid gap-3" data-testid="record-videos">
      <h2 id={`${form}-heading`} className="font-display text-2xl">
        {t('Videos')}
      </h2>
      <p className="max-w-[60ch] text-ui text-fg-muted">
        {t('Up to {max} videos from YouTube or Vimeo, shown on the public profile in this order. Paste the video’s address; nothing is uploaded. Leave a row empty to remove it.', { max: t.num(media.videoMax) })}
      </p>
      <form id={form} action={saveRecordVideosAction.bind(null, IDLE)} noValidate className="grid gap-4" data-testid="record-videos-form">
        {current.status === 'error' ? (
          <p id={messageId(form)} role="alert" tabIndex={-1} className="text-ui text-danger">
            <span className="font-semibold">{t('Not saved:')}</span> {formError ? t(formError) : t('Check the highlighted fields.')}
          </p>
        ) : null}
        <input type="hidden" name="personId" value={media.personId} />
        <input type="hidden" name="slug" value={media.slug} />
        <ol className="grid gap-4">
          {rows.map((row, i) => {
            const titleError = fields[`videos.${i}.title`];
            const urlError = fields[`videos.${i}.url`];
            return (
              <li key={i} className="grid gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] sm:gap-3" data-testid="record-video-row">
                <div className="grid gap-1.5">
                  <label htmlFor={`${form}-${i}-title`} className="text-sm font-semibold">
                    {t('Video {n} title', { n: i + 1 })}
                  </label>
                  <input
                    id={`${form}-${i}-title`}
                    name={`videos.${i}.title`}
                    type="text"
                    defaultValue={row.title}
                    maxLength={100}
                    autoComplete="off"
                    aria-invalid={titleError ? true : undefined}
                    aria-describedby={titleError ? `${form}-${i}-title-error` : undefined}
                    className={fieldClassName}
                  />
                  {titleError ? (
                    <p id={`${form}-${i}-title-error`} className="text-sm text-danger">
                      {t(titleError)}
                    </p>
                  ) : null}
                </div>
                <div className="grid gap-1.5">
                  <label htmlFor={`${form}-${i}-url`} className="text-sm font-semibold">
                    {t('Video {n} address', { n: i + 1 })}
                  </label>
                  <input
                    id={`${form}-${i}-url`}
                    name={`videos.${i}.url`}
                    type="url"
                    inputMode="url"
                    defaultValue={row.url}
                    maxLength={1000}
                    autoComplete="off"
                    placeholder="https://www.youtube.com/watch?v=…"
                    aria-invalid={urlError ? true : undefined}
                    aria-describedby={urlError ? `${form}-${i}-url-error` : undefined}
                    className={fieldClassName}
                  />
                  {urlError ? (
                    <p id={`${form}-${i}-url-error`} className="text-sm text-danger">
                      {t(urlError)}
                    </p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
        <p className="text-sm text-fg-muted">{t('Save to get more empty rows.')}</p>
        <div>
          <button type="submit" className={submit} data-testid="record-videos-save">
            {t('Save the videos')}
          </button>
        </div>
      </form>
    </section>
  );
}

/**
 * "Add a photo" as the server renders it: it posts to the Server Action, so it works before (and
 * without) JavaScript. Once the page has its script, RecordPhotoUploadSlot loads the uploader, which
 * takes over its submit and sends larger files through /api/rpc, outside the page's initial JavaScript.
 */
function PlainPhotoForm({ t, personId, slug, state }: { t: AdminT; personId: string; slug: string; state: FormState }) {
  const form = RECORD_PHOTO_ADD_FORM;
  const fileError = state.status === 'error' ? state.fields?.file : undefined;
  return (
    <form id={form} action={addRecordPhotoAction.bind(null, IDLE)} encType="multipart/form-data" noValidate className="grid gap-4 rounded-sm border border-border-subtle p-4" data-testid="record-photo-form">
      <h3 className="font-display text-xl">{t('Add a photo')}</h3>
      <FormMessage form={form} state={state} single />
      <input type="hidden" name="personId" value={personId} />
      <input type="hidden" name="slug" value={slug} />
      <div className="grid gap-1.5">
        <label htmlFor={fieldId(form, 'file')} className="text-sm font-semibold">
          {t('Photo')}
        </label>
        <input id={fieldId(form, 'file')} name="file" type="file" accept="image/jpeg,image/png,image/webp" aria-describedby={`${fieldId(form, 'file')}-hint`} aria-invalid={fileError ? true : undefined} className="min-h-11 text-ui" />
        <p id={`${fieldId(form, 'file')}-hint`} className="text-sm text-fg-muted">
          {t('JPEG, PNG or WebP, up to {mb} MB. Its metadata and location are removed.', { mb: RECORD_PHOTO_MAX_MB })}
        </p>
        <p className="text-sm text-danger" role="alert" data-upload-status hidden={!fileError}>
          {fileError}
        </p>
      </div>
      <TextField form={form} name="caption" label={t('Caption')} optional autoComplete="off" maxLength={200} defaultValue={state.values?.caption} state={IDLE} className="max-w-[34rem]" />
      <div>
        <button type="submit" className={buttonVariants({ variant: 'secondary', size: 'lg' })} data-testid="record-photo-add">
          {t('Add the photo')}
        </button>
      </div>
    </form>
  );
}

/**
 * "Ranks" (ADR 0094): the ranks the archive records on a record without an owner, the latest first,
 * each with an optional date and description. Emptying a row's fields removes that rank from the
 * profile (it is kept, withdrawn). Plain inputs, no client script.
 */
export function RanksSection({ t, ranks, state }: { t: AdminT; ranks: ArchiveRanksView; state: FormState | null }) {
  const form = RECORD_RANKS_FORM;
  const current = state ?? IDLE;
  const count = Math.min(RECORD_RANK_ROWS, ranks.max, Math.max(2, ranks.ranks.length + 1));
  const rows = Array.from({ length: count }, (_, i) => ({
    id: current.values?.[`ranks.${i}.id`] ?? ranks.ranks[i]?.id ?? '',
    rank: current.values?.[`ranks.${i}.rank`] ?? ranks.ranks[i]?.rank ?? '',
    date: current.values?.[`ranks.${i}.date`] ?? ranks.ranks[i]?.date ?? '',
    description: current.values?.[`ranks.${i}.description`] ?? ranks.ranks[i]?.description ?? '',
  }));
  const fields = current.status === 'error' ? (current.fields ?? {}) : {};
  // TextAreaField shows its error as given: the words of the panel's language.
  const translatedState: FormState = current.status === 'error' ? { ...current, fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, t(v)])) } : IDLE;
  const formError = current.status === 'error' ? (fields.ranks ?? (Object.keys(fields).length === 0 ? current.message : null)) : null;
  const error = (key: string, id: string) =>
    fields[key] ? (
      <p id={id} className="text-sm text-danger">
        {t(fields[key])}
      </p>
    ) : null;
  return (
    <section aria-labelledby={`${form}-heading`} className="grid gap-3" data-testid="record-ranks">
      <h2 id={`${form}-heading`} className="font-display text-2xl">
        {t('Ranks')}
      </h2>
      <p className="max-w-[60ch] text-ui text-fg-muted">
        {t('The ranks or titles of this person, shown on the public profile as “Recorded by the archive”. The latest date is the current rank. Use the description for what the rank means and where it is recorded. Empty a row to remove that rank.')}
      </p>
      <form id={form} action={saveRecordRanksAction.bind(null, IDLE)} noValidate className="grid gap-4" data-testid="record-ranks-form">
        {current.status === 'error' ? (
          <p id={messageId(form)} role="alert" tabIndex={-1} className="text-ui text-danger">
            <span className="font-semibold">{t('Not saved:')}</span> {formError ? t(formError) : t('Check the highlighted fields.')}
          </p>
        ) : null}
        <input type="hidden" name="personId" value={ranks.personId} />
        <input type="hidden" name="slug" value={ranks.slug} />
        <ol className="grid gap-6">
          {rows.map((row, i) => {
            const id = (field: string) => `${form}-${i}-${field}`;
            const invalid = (field: string) => (fields[`ranks.${i}.${field}`] ? true : undefined);
            const describedBy = (field: string, hint?: string) => [hint, fields[`ranks.${i}.${field}`] ? `${id(field)}-error` : null].filter(Boolean).join(' ') || undefined;
            return (
              <li key={i} className="grid gap-3 border-l border-border-subtle pl-4" data-testid="record-rank-row">
                {row.id ? <input type="hidden" name={`ranks.${i}.id`} value={row.id} /> : null}
                <div className="grid gap-3 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                  <div className="grid gap-1.5">
                    <label htmlFor={id('rank')} className="text-sm font-semibold">
                      {t('Rank {n}', { n: i + 1 })}
                    </label>
                    <input id={id('rank')} name={`ranks.${i}.rank`} type="text" defaultValue={row.rank} maxLength={120} autoComplete="off" aria-invalid={invalid('rank')} aria-describedby={describedBy('rank')} className={fieldClassName} />
                    {error(`ranks.${i}.rank`, `${id('rank')}-error`)}
                  </div>
                  <div className="grid gap-1.5">
                    <label htmlFor={id('date')} className="text-sm font-semibold">
                      {t('Date')} <span className="font-normal text-fg-muted">{t('(optional)')}</span>
                    </label>
                    <input
                      id={id('date')}
                      name={`ranks.${i}.date`}
                      type="text"
                      inputMode="numeric"
                      defaultValue={row.date}
                      maxLength={10}
                      autoComplete="off"
                      placeholder="1950"
                      aria-invalid={invalid('date')}
                      aria-describedby={describedBy('date', `${form}-date-hint`)}
                      className={fieldClassName}
                    />
                    {error(`ranks.${i}.date`, `${id('date')}-error`)}
                  </div>
                </div>
                <TextAreaField form={form} name={`ranks.${i}.description`} label={t('Description')} optional maxLength={500} rows={2} defaultValue={row.description} state={translatedState} />
              </li>
            );
          })}
        </ol>
        <p id={`${form}-date-hint`} className="text-sm text-fg-muted">
          {t('A date is a year (1950), a month (1950-05) or a day (1950-05-12). Descriptions are at most 500 characters. Save to get another empty row.')}
        </p>
        <div>
          <button type="submit" className={submit} data-testid="record-ranks-save">
            {t('Save the ranks')}
          </button>
        </div>
      </form>
    </section>
  );
}

/**
 * "Teacher not known" (tester feedback 2026-12-16, ADR 0098): the sources show the person practised,
 * but no teacher is recorded. The source is required (staff only); the lineage and the public line
 * are optional. Not offered while a teacher is on the record.
 */
export function TeacherUnknownSection({ t, view, state }: { t: AdminT; view: TeacherUnknownView; state: FormState | null }) {
  const form = RECORD_TEACHER_UNKNOWN_FORM;
  const current = state ?? IDLE;
  const translated: FormState = current.status === 'error' ? { ...current, fields: Object.fromEntries(Object.entries(current.fields ?? {}).map(([k, v]) => [k, t(v)])) } : IDLE;
  const value = (key: 'lineageId' | 'source' | 'publicSource') => current.values?.[key] ?? (view.mark ? (view.mark[key] ?? '') : '');
  return (
    <section aria-labelledby={`${form}-heading`} className="grid gap-3" data-testid="record-teacher-unknown">
      <h2 id={`${form}-heading`} className="font-display text-2xl">
        {t('Teacher not known')}
      </h2>
      {view.hasTeacher ? (
        <p className="max-w-[60ch] text-ui text-fg-muted">{t('A teacher of this person is on the record, so this is not offered.')}</p>
      ) : (
        <>
          <p className="max-w-[60ch] text-ui text-fg-muted">
            {view.mark
              ? t('Marked: the public profile says the person practised and the teacher is not known. The lineage view shows them at the top of the lineage chosen here. Linking a teacher clears the mark.')
              : t('For a person the sources show practised Wing Chun, with no record of who taught them. The public profile says so, and the lineage view shows them at the top of the lineage chosen here, with their students below.')}
          </p>
          <form id={form} action={saveRecordTeacherUnknownAction.bind(null, IDLE)} noValidate className="grid gap-4" data-testid="record-teacher-unknown-form">
            <FormMessage form={form} state={translated} single />
            <input type="hidden" name="personId" value={view.personId} />
            <input type="hidden" name="slug" value={view.slug} />
            <div className="grid gap-1.5 sm:max-w-[34rem]">
              <label htmlFor={fieldId(form, 'lineageId')} className="text-sm font-semibold">
                {t('Lineage')} <span className="font-normal text-fg-muted">{t('(optional)')}</span>
              </label>
              <select id={fieldId(form, 'lineageId')} name="lineageId" defaultValue={value('lineageId')} className={fieldClassName}>
                <option value="">{t('Not known')}</option>
                {view.lineages.map((l) => (
                  <option key={l.id} value={l.id} translate="no">
                    {l.name}
                  </option>
                ))}
              </select>
            </div>
            <TextAreaField form={form} name="source" label={t('Source')} rows={2} maxLength={2000} defaultValue={value('source')} hint={t('Where the practice is recorded (a book and page, a photo, an article). Staff only.')} state={translated} className="max-w-[40rem]" />
            <TextField form={form} name="publicSource" label={t('Public source line')} optional autoComplete="off" maxLength={300} defaultValue={value('publicSource')} hint={t('Shown on the profile after “According to”.')} state={translated} className="max-w-[40rem]" />
            <div className="flex flex-wrap gap-3">
              <button type="submit" name="intent" value="save" className={submit} data-testid="record-teacher-unknown-save">
                {view.mark ? t('Save the mark') : t('Mark: teacher not known')}
              </button>
              {view.mark ? (
                <button type="submit" name="intent" value="clear" className={buttonVariants({ variant: 'ghost', size: 'lg' })} data-testid="record-teacher-unknown-clear">
                  {t('Clear the mark')}
                </button>
              ) : null}
            </div>
          </form>
        </>
      )}
    </section>
  );
}
