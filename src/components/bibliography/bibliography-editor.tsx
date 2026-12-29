// "Books and articles" for the people who keep a profile (owner decision 2026-12-21,
// docs/adr/0100-bibliography.md): the archive's staff on a record's page, and a member on
// /dashboard/profile. The works on the profile, each with "Change" (how it concerns the person and,
// for the account that entered it or the archive, its details) and "Remove from this profile"; a
// search of the catalogue, so a work already entered is tied instead of entered twice; and a form
// for a new work. Server Components with native fields, posting to thin Server Actions; every
// answer comes back through the page. No JavaScript, so neither page's budget grows. Every target
// is at least 44 px.

import { confirmFirst } from '@/components/confirm/confirm-first';
import { buttonVariants } from '@/components/ui/button-variants';
import { BIBLIOGRAPHY_LANGS, languageName } from '@/lib/bibliography-langs';
import { cx } from '@/lib/cx';
import { fieldId, type FormState, IDLE, messageId } from '@/lib/form-state';
import {
  BIBLIOGRAPHY_AUTHORS_MAX,
  BIBLIOGRAPHY_CONTAINER_MAX,
  BIBLIOGRAPHY_KINDS,
  BIBLIOGRAPHY_NOTE_MAX,
  BIBLIOGRAPHY_ROLES,
  BIBLIOGRAPHY_TITLE_MAX,
  BIBLIOGRAPHY_URL_MAX,
  type BibliographyDetails,
  type BibliographyEditorEntry,
  type BibliographyRole,
  type BibliographyView,
  type CatalogueHit,
} from '@/server/services/bibliography';
import { Citation, kindLabel, type Translate } from './citation';
import { AuthorMatches } from './author-matches';
import { addFormId, editFormId, SEARCH_PARAM, tieFormId, untieFormId } from './form-ids';

export type Action = (previous: FormState, form: FormData) => Promise<void>;

export interface BibliographyForms {
  /** The id stem of this page's forms ("record-works", "profile-works"); each form adds its own part. */
  prefix: string;
  /** The page's own address, for the catalogue search (a GET form). */
  page: string;
  add: Action;
  save: Action;
  tie: Action;
  untie: Action;
  /** ADR 0104, the archive's staff only: link a profile an author's name matches, as the author. */
  linkAuthor?: Action;
}

export const fieldClass = cx(
  'block min-h-12 w-full min-w-0 rounded-sm border border-border-strong bg-surface-1 px-4 text-field text-fg',
  'hover:border-fg-muted focus-visible:border-fg aria-invalid:border-danger',
);


export function roleLabel(t: Translate, role: BibliographyRole): string {
  return role === 'author' ? t('Written by this person') : role === 'about' ? t('About this person') : t('Mentions this person');
}

export function Message({ t, form, state }: { t: Translate; form: string; state: FormState }) {
  if (state.status === 'idle' || !state.message) return null;
  const error = state.status === 'error';
  return (
    <p id={messageId(form)} role={error ? 'alert' : 'status'} tabIndex={-1} className={cx('rounded-sm border-l-4 bg-surface-2 px-4 py-3 text-ui', error ? 'border-danger' : 'border-fg')}>
      {error ? <span className="font-semibold">{t('Not saved:')} </span> : null}
      {t(state.message)}
    </p>
  );
}

export function Field({
  t,
  form,
  name,
  label,
  hint,
  state,
  optional,
  children,
}: {
  t: Translate;
  form: string;
  name: string;
  label: string;
  hint?: string;
  state: FormState;
  optional?: boolean;
  children: (props: { id: string; 'aria-invalid'?: true; 'aria-describedby'?: string }) => React.ReactNode;
}) {
  const id = fieldId(form, name);
  const error = state.status === 'error' ? state.fields?.[name] : undefined;
  const described = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(' ') || undefined;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] content-start gap-1.5">
      <label htmlFor={id} className="text-sm font-semibold">
        {label}
        {optional ? <span className="font-normal text-fg-muted"> {t('(optional)')}</span> : null}
      </label>
      {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': described })}
      {hint ? (
        <p id={`${id}-hint`} className="text-sm text-fg-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-sm text-danger">
          {t(error)}
        </p>
      ) : null}
    </div>
  );
}

export function RoleField({ t, form, state, value }: { t: Translate; form: string; state: FormState; value: string }) {
  return (
    <Field t={t} form={form} name="role" label={t('How the work concerns this person')} state={state}>
      {(props) => (
        <select {...props} name="role" defaultValue={state.values?.role ?? value} className={cx(fieldClass, 'appearance-auto')}>
          {BIBLIOGRAPHY_ROLES.map((role) => (
            <option key={role} value={role}>
              {roleLabel(t, role)}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

/** The details of a work: kind, title, language, English title, authors, where it appeared, year, ISBN, link, note. */
export function DetailFields({ t, locale, form, state, work }: { t: Translate; locale: string; form: string; state: FormState; work: BibliographyDetails | null }) {
  const v = (name: keyof BibliographyDetails) => state.values?.[`work.${name}`] ?? (work?.[name] === null || work?.[name] === undefined ? '' : String(work[name]));
  const langs = [...BIBLIOGRAPHY_LANGS].map((tag) => ({ tag, name: languageName(tag, locale) })).sort((a, b) => a.name.localeCompare(b.name, locale));
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field t={t} form={form} name="work.kind" label={t('Kind of work')} state={state}>
          {(props) => (
            <select {...props} name="work.kind" defaultValue={v('kind') || 'book'} className={cx(fieldClass, 'appearance-auto')}>
              {BIBLIOGRAPHY_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {kindLabel(t, kind)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field t={t} form={form} name="work.lang" label={t('Language of the work')} state={state} optional>
          {(props) => (
            <select {...props} name="work.lang" defaultValue={v('lang')} className={cx(fieldClass, 'appearance-auto')}>
              <option value="">{t('Not given')}</option>
              {langs.map((lang) => (
                <option key={lang.tag} value={lang.tag}>
                  {lang.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <Field t={t} form={form} name="work.title" label={t('Title')} hint={t('As printed, in any script.')} state={state}>
        {(props) => <input {...props} name="work.title" type="text" required maxLength={BIBLIOGRAPHY_TITLE_MAX} autoComplete="off" defaultValue={v('title')} className={fieldClass} />}
      </Field>
      <Field t={t} form={form} name="work.titleEn" label={t('Title in English')} hint={t('For a work in another language.')} state={state} optional>
        {(props) => <input {...props} name="work.titleEn" type="text" lang="en" maxLength={BIBLIOGRAPHY_TITLE_MAX} autoComplete="off" defaultValue={v('titleEn')} className={fieldClass} />}
      </Field>
      <Field t={t} form={form} name="work.authors" label={t('Authors')} hint={t('As printed, separated by commas.')} state={state} optional>
        {(props) => <input {...props} name="work.authors" type="text" maxLength={BIBLIOGRAPHY_AUTHORS_MAX} autoComplete="off" defaultValue={v('authors')} className={fieldClass} />}
      </Field>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,3fr)_minmax(0,1fr)]">
        <Field t={t} form={form} name="work.container" label={t('Publisher, journal or book')} hint={t('Where it appeared: the publisher of a book, the journal of an article, the book of a chapter.')} state={state} optional>
          {(props) => <input {...props} name="work.container" type="text" maxLength={BIBLIOGRAPHY_CONTAINER_MAX} autoComplete="off" defaultValue={v('container')} className={fieldClass} />}
        </Field>
        <Field t={t} form={form} name="work.year" label={t('Year')} state={state} optional>
          {(props) => <input {...props} name="work.year" type="text" inputMode="numeric" maxLength={4} autoComplete="off" defaultValue={v('year')} className={fieldClass} />}
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Field t={t} form={form} name="work.isbn" label="ISBN" state={state} optional>
          {(props) => <input {...props} name="work.isbn" type="text" maxLength={20} autoComplete="off" translate="no" defaultValue={v('isbn')} className={fieldClass} />}
        </Field>
        <Field t={t} form={form} name="work.url" label={t('Link')} hint={t('An address that starts with https://, where the work can be read or found.')} state={state} optional>
          {(props) => <input {...props} name="work.url" type="url" inputMode="url" maxLength={BIBLIOGRAPHY_URL_MAX} autoComplete="off" defaultValue={v('url')} className={fieldClass} />}
        </Field>
      </div>
      <Field t={t} form={form} name="work.note" label={t('Note')} hint={t('Shown on the profile under the work: which pages, which edition.')} state={state} optional>
        {(props) => <textarea {...props} name="work.note" rows={3} maxLength={BIBLIOGRAPHY_NOTE_MAX} defaultValue={v('note')} className={cx(fieldClass, 'min-h-24 py-3 leading-relaxed')} />}
      </Field>
    </>
  );
}

/** ADR 0101: an optional cover picture; on a work that has one, "Remove the cover picture" too. */
export function CoverField({ t, form, state, hasCover }: { t: Translate; form: string; state: FormState; hasCover: boolean }) {
  return (
    <div className="grid gap-2">
      <Field t={t} form={form} name="cover" label={hasCover ? t('New cover picture') : t('Cover picture')} hint={t('A JPEG, PNG or WebP of at most 5 MB: the front of the book or the first page of the article.')} state={state} optional>
        {(props) => <input {...props} name="cover" type="file" accept="image/jpeg,image/png,image/webp" className="min-h-11 text-ui file:mr-3 file:min-h-11 file:rounded-sm file:border file:border-border-strong file:bg-surface-1 file:px-4" data-testid="works-cover-input" />}
      </Field>
      {hasCover ? (
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-ui">
          <input type="checkbox" name="coverRemove" value="1" className="size-6" data-testid="works-cover-remove" />
          {t('Remove the cover picture')}
        </label>
      ) : null}
    </div>
  );
}

function Entry({ t, locale, view, entry, forms, states }: { t: Translate; locale: string; view: BibliographyView; entry: BibliographyEditorEntry; forms: BibliographyForms; states: ReadonlyMap<string, FormState> }) {
  const editForm = editFormId(forms.prefix, entry.id);
  const untieForm = untieFormId(forms.prefix, entry.id);
  const editState = states.get(editForm) ?? IDLE;
  const untieState = states.get(untieForm) ?? IDLE;
  return (
    <li className="grid gap-2 border-b border-border-subtle py-3" data-testid="works-entry" data-work={entry.id}>
      <p className="text-sm font-semibold text-fg-muted">{roleLabel(t, entry.role)}</p>
      <Citation t={t} locale={locale} work={entry} />
      {entry.removed ? (
        <p className="text-sm" data-testid="works-removed">
          <span className="font-semibold">{t('Taken off the public pages by the moderators.')}</span> {t('Reason: {reason}', { reason: entry.removed.reason })}
        </p>
      ) : null}
      {entry.otherProfiles > 0 ? <p className="text-sm text-fg-muted">{t('Also on {n} other profiles.', { n: entry.otherProfiles })}</p> : null}
      {view.editable && forms.linkAuthor ? <AuthorMatches t={t} prefix={forms.prefix} entryId={entry.id} matches={entry.authorMatches} states={states} link={forms.linkAuthor} back={view.slug} /> : null}
      {view.editable ? (
        <div className="flex flex-wrap items-start gap-x-6">
          {entry.removed ? null : (
            <details open={editState.status === 'error' || undefined} className="min-w-0 grow basis-full">
              <summary className="link inline-flex min-h-11 cursor-pointer items-center">{t('Change')}</summary>
              <form id={editForm} action={forms.save.bind(null, IDLE)} encType="multipart/form-data" noValidate className="mt-2 grid gap-4" data-testid="works-edit-form">
                <Message t={t} form={editForm} state={editState} />
                <input type="hidden" name="personId" value={view.personId} />
                <input type="hidden" name="slug" value={view.slug} />
                <input type="hidden" name="entryId" value={entry.id} />
                <RoleField t={t} form={editForm} state={editState} value={entry.role} />
                {entry.canEdit ? (
                  <>
                    <input type="hidden" name="details" value="1" />
                    {entry.otherProfiles > 0 ? <p className="text-sm text-fg-muted">{t('A change of the details shows on every profile the work is on.')}</p> : null}
                    <DetailFields t={t} locale={locale} form={editForm} state={editState} work={entry} />
                    <CoverField t={t} form={editForm} state={editState} hasCover={entry.cover !== null} />
                  </>
                ) : (
                  <p className="text-sm text-fg-muted">{t('Someone else entered this work: only they, or the archive, change its details.')}</p>
                )}
                <div>
                  <button type="submit" className={buttonVariants({ variant: 'secondary', size: 'lg' })}>
                    {t('Save')}
                  </button>
                </div>
              </form>
            </details>
          )}
          <form id={untieForm} action={forms.untie.bind(null, IDLE)} noValidate {...confirmFirst({ title: t('Remove this work from the profile?'), text: t('The profile no longer lists it. Other profiles that list it keep it.'), yes: t('Remove from this profile'), no: t('Go back') })} className="grid gap-2">
            <Message t={t} form={untieForm} state={untieState} />
            <input type="hidden" name="personId" value={view.personId} />
            <input type="hidden" name="slug" value={view.slug} />
            <input type="hidden" name="entryId" value={entry.id} />
            <button type="submit" className={cx(buttonVariants({ variant: 'secondary', size: 'sm' }), 'min-h-11')} data-testid="works-untie">
              {t('Remove from this profile')}
            </button>
          </form>
        </div>
      ) : null}
    </li>
  );
}

export function BibliographyEditor({
  t,
  locale,
  view,
  forms,
  states,
  query,
  hits,
  done,
  headingClassName,
}: {
  t: Translate;
  locale: string;
  view: BibliographyView;
  forms: BibliographyForms;
  /** The answer of the form that was sent last, by its form id. */
  states: ReadonlyMap<string, FormState>;
  /** The words of the catalogue search, and what it found (null before a search). */
  query: string;
  hits: readonly CatalogueHit[] | null;
  /** What the last change did, shown at the top of the section. */
  done: string | null;
  headingClassName: string;
}) {
  const heading = `${forms.prefix}-heading`;
  const searchId = `${forms.prefix}-search`;
  const addForm = addFormId(forms.prefix);
  const addState = states.get(addForm) ?? IDLE;
  const full = view.works.length >= view.max;
  return (
    <section aria-labelledby={heading} className="grid gap-4" data-testid="works-editor">
      <h2 id={heading} className={headingClassName}>
        {t('Books and articles')}
      </h2>
      <p className="max-w-[60ch] text-ui text-fg-muted">
        {t('Books and articles this person wrote, that are about them, or that mention them. A work is entered once and can be on several profiles; it shows on the public profile at once.')}
      </p>
      {done ? (
        <p id={`${forms.prefix}-done`} role="status" tabIndex={-1} className="rounded-sm border-l-4 border-fg bg-surface-2 px-4 py-3 text-ui" data-testid="works-done">
          {t(done)}
        </p>
      ) : null}
      {view.works.length > 0 ? (
        <ul className="grid" data-testid="works-list">
          {view.works.map((entry) => (
            <Entry key={entry.id} t={t} locale={locale} view={view} entry={entry} forms={forms} states={states} />
          ))}
        </ul>
      ) : (
        <p className="text-ui" data-testid="works-empty">
          {t('No books or articles yet.')}
        </p>
      )}
      {view.editable && !full ? (
        <>
          <section aria-labelledby={searchId} className="grid gap-3 rounded-sm border border-border-subtle p-4">
            <h3 id={searchId} className="font-display text-lg">
              {t('Add from the catalogue')}
            </h3>
            <form method="get" action={`${forms.page}#${searchId}`} className="flex flex-wrap items-end gap-3" data-testid="works-search-form">
              <div className="grid min-w-0 grow basis-64 gap-1.5">
                <label htmlFor={`${searchId}-q`} className="text-sm font-semibold">
                  {t('Title, author or ISBN')}
                </label>
                <input id={`${searchId}-q`} name={SEARCH_PARAM} type="search" defaultValue={query} maxLength={200} autoComplete="off" className={fieldClass} />
              </div>
              <button type="submit" className={buttonVariants({ variant: 'secondary', size: 'lg' })}>
                {t('Search')}
              </button>
            </form>
            {hits !== null ? (
              hits.length > 0 ? (
                <ul className="grid" data-testid="works-hits">
                  {hits.map((hit) => {
                    const form = tieFormId(forms.prefix, hit.id);
                    const state = states.get(form) ?? IDLE;
                    return (
                      <li key={hit.id} className="grid gap-2 border-b border-border-subtle py-3" data-testid="works-hit">
                        <Citation t={t} locale={locale} work={hit} />
                        {hit.tied ? (
                          <p className="text-sm font-semibold">{t('Already on this profile.')}</p>
                        ) : (
                          <form id={form} action={forms.tie.bind(null, IDLE)} noValidate className="flex flex-wrap items-end gap-3">
                            <Message t={t} form={form} state={state} />
                            <input type="hidden" name="personId" value={view.personId} />
                            <input type="hidden" name="slug" value={view.slug} />
                            <input type="hidden" name="entryId" value={hit.id} />
                            <input type="hidden" name={SEARCH_PARAM} value={query} />
                            <div className="min-w-0 grow basis-64">
                              <RoleField t={t} form={form} state={state} value="about" />
                            </div>
                            <button type="submit" className={buttonVariants({ variant: 'secondary', size: 'lg' })} data-testid="works-tie">
                              {t('Add to this profile')}
                            </button>
                          </form>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-ui" data-testid="works-no-hits">
                  {t('Nothing in the catalogue matches. Enter the work below.')}
                </p>
              )
            ) : null}
          </section>
          <section aria-labelledby={`${addForm}-heading`} className="grid gap-3 rounded-sm border border-border-subtle p-4">
            <h3 id={`${addForm}-heading`} className="font-display text-lg">
              {t('Enter a new work')}
            </h3>
            <form id={addForm} action={forms.add.bind(null, IDLE)} encType="multipart/form-data" noValidate className="grid gap-4" data-testid="works-add-form">
              <Message t={t} form={addForm} state={addState} />
              <input type="hidden" name="personId" value={view.personId} />
              <input type="hidden" name="slug" value={view.slug} />
              <RoleField t={t} form={addForm} state={addState} value="author" />
              <DetailFields t={t} locale={locale} form={addForm} state={addState} work={null} />
              <CoverField t={t} form={addForm} state={addState} hasCover={false} />
              {addState.status === 'error' && addState.fields?.['work.title']?.startsWith('A work with this title') ? (
                <label className="flex min-h-11 cursor-pointer items-center gap-3 text-ui">
                  <input type="checkbox" name="allowDuplicate" value="on" className="size-6" />
                  {t('It is a different work (another edition, say): enter it again')}
                </label>
              ) : null}
              <div>
                <button type="submit" className={buttonVariants({ variant: 'secondary', size: 'lg' })} data-testid="works-add">
                  {t('Add the work')}
                </button>
              </div>
            </form>
          </section>
        </>
      ) : null}
      {view.editable && full ? <p className="text-ui">{t('This profile lists as many works as it can: remove one to add another.')}</p> : null}
    </section>
  );
}
