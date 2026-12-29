// "Books and articles" of a public profile (owner decision 2026-12-21, docs/adr/0100-bibliography.md):
// the works of the shared catalogue tied to this person, grouped by how they concern the person
// (written by them, about them, mentioning them), the newest first, each with the other public
// people it is tied to. Links open in the same tab and are marked as entered by members (rel
// nofollow ugc), never with a referrer. Staff with a verified second factor get "Remove a book or
// article" with a reason, kept in the audit log and sent to the account that entered it. A Server
// Component: no JavaScript for anyone.

import Link from 'next/link';

import { Citation, english } from '@/components/bibliography/citation';
import { ConfirmFirst } from '@/components/confirm/confirm-first';
import { AlertIcon } from '@/components/icons';
import { LatinName } from '@/components/lineage/person-name';
import { buttonVariants } from '@/components/ui/button-variants';
import { cx } from '@/lib/cx';
import { fieldId, type FormState, IDLE, messageId, summaryId } from '@/lib/form-state';
import type { ProfileBibliographyDto } from '@/server/dto/public';
import { removeProfileWorkAction } from './bibliography-actions';
import { PROFILE_WORK_REMOVE_FORM } from './form-ids';

type Work = ProfileBibliographyDto['works'][number];

const fieldClass = cx(
  'block min-h-12 w-full min-w-0 rounded-sm border border-border-strong bg-surface-1 px-4 text-field text-fg',
  'hover:border-fg-muted focus-visible:border-fg aria-invalid:border-danger',
);

const OTHER_ROLE: Record<Work['role'], string> = { author: 'by', about: 'about', mentioned: 'mentions' };

function Others({ work }: { work: Work }) {
  if (work.people.length === 0) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-sm">
      <span className="text-fg-muted">Also on the profiles of</span>
      {work.people.map((p, i) => (
        <span key={p.slug} className="inline-flex items-center gap-x-1">
          <Link href={`/people/${p.slug}`} prefetch={false} className="link inline-flex min-h-11 items-center">
            <LatinName name={p.displayName} />
          </Link>
          <span className="text-fg-muted">
            ({OTHER_ROLE[p.role]}){i < work.people.length - 1 ? ',' : ''}
          </span>
        </span>
      ))}
    </p>
  );
}

function Group({ title, works }: { title: string; works: Work[] }) {
  if (works.length === 0) return null;
  return (
    <div className="grid gap-2">
      <h3 className="font-semibold">{title}</h3>
      <ul className="grid gap-3" aria-label={title}>
        {works.map((work) => (
          <li key={work.id} className="grid gap-1 border-b border-border-subtle pb-3" data-testid="profile-work">
            <Citation t={english} locale="en" work={work} />
            <Others work={work} />
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ProfileBibliography({
  slug,
  name,
  works,
  staff,
  removed,
  initial,
}: {
  slug: string;
  name: string;
  works: readonly Work[];
  staff: boolean;
  /** What staff just took down: a whole work, or only a cover picture (ADR 0101). */
  removed: 'work' | 'cover' | null;
  initial: FormState | null;
}) {
  if (works.length === 0 && !removed) return null;
  return (
    <section aria-labelledby="works-heading" className="grid gap-4 border-t border-border-subtle pt-6" data-testid="profile-works">
      <h2 id="works-heading" className="font-display text-2xl">
        Books and articles
      </h2>
      {removed && staff ? (
        <p role="status" className="text-sm font-semibold" data-testid="profile-work-removed">
          {removed === 'cover'
            ? 'The cover picture was removed. The account that entered the work was told why.'
            : 'The work was taken off the public pages. The account that entered it was told why.'}
        </p>
      ) : null}
      <Group title={`Written by ${name}`} works={works.filter((w) => w.role === 'author')} />
      <Group title={`About ${name}`} works={works.filter((w) => w.role === 'about')} />
      <Group title={`Mentioning ${name}`} works={works.filter((w) => w.role === 'mentioned')} />
      <p className="text-sm">
        <Link href="/library" className="link inline-flex min-h-11 items-center" data-testid="profile-works-library">
          Browse the whole library
        </Link>
      </p>
      {staff && works.length > 0 ? (
        <section aria-labelledby="works-moderation" className="grid gap-3 rounded-sm border border-border-strong p-4" data-testid="profile-works-moderation">
          <h3 id="works-moderation" className="font-display text-lg">
            Moderation
          </h3>
          <ConfirmFirst
            title="Remove this work?"
            text="It leaves the Library and every profile and cannot be put back here. The account that entered it reads your reason."
            yes="Remove the work"
          >
            <RemoveWorkForm slug={slug} works={works} initial={initial} />
          </ConfirmFirst>
        </section>
      ) : null}
    </section>
  );
}

function Problem({ id, text }: { id: string; text: string | undefined }) {
  if (!text) return null;
  return (
    <p id={id} className="flex items-start gap-1.5 text-sm text-danger">
      <AlertIcon size={16} className="mt-0.5" />
      <span>{text}</span>
    </p>
  );
}

function RemoveWorkForm({ slug, works, initial }: { slug: string; works: readonly Work[]; initial: FormState | null }) {
  const state = initial ?? IDLE;
  const form = PROFILE_WORK_REMOVE_FORM;
  const failed = state.status === 'error';
  const workError = failed ? state.fields?.id : undefined;
  const reasonError = failed ? state.fields?.reason : undefined;
  const workId = fieldId(form, 'id');
  const reasonId = fieldId(form, 'reason');
  return (
    <form id={form} action={removeProfileWorkAction.bind(null, IDLE)} noValidate className="grid gap-3" data-testid="profile-work-remove-form">
      <div id={summaryId(form)} tabIndex={-1} className="outline-none">
        {failed && state.message ? (
          <p id={messageId(form)} role="alert" className="flex items-start gap-1.5 font-semibold text-danger">
            <AlertIcon size={16} className="mt-1" />
            <span>{state.message}</span>
          </p>
        ) : null}
      </div>
      <input type="hidden" name="slug" value={slug} />
      <div className="grid gap-1.5">
        <label htmlFor={workId} className="text-sm font-semibold">
          Book or article
        </label>
        <select
          id={workId}
          name="id"
          autoComplete="off"
          defaultValue={state.values?.id ?? works[0]?.id ?? ''}
          aria-invalid={workError ? true : undefined}
          aria-describedby={workError ? `${workId}-error` : undefined}
          className={fieldClass}
        >
          {works.map((work) => (
            <option key={work.id} value={work.id}>
              {work.title}
              {work.year === null ? '' : ` (${work.year})`}
            </option>
          ))}
        </select>
        <Problem id={`${workId}-error`} text={workError} />
      </div>
      <div className="grid gap-1.5">
        <label htmlFor={reasonId} className="text-sm font-semibold">
          Reason
        </label>
        <p id={`${reasonId}-hint`} className="text-sm text-fg-muted">
          Kept in the audit log and sent to the account that entered the work. The work leaves every profile it is on; it is kept, not deleted.
        </p>
        <textarea
          id={reasonId}
          name="reason"
          rows={3}
          maxLength={1000}
          required
          defaultValue={state.values?.reason ?? ''}
          aria-invalid={reasonError ? true : undefined}
          aria-describedby={reasonError ? `${reasonId}-hint ${reasonId}-error` : `${reasonId}-hint`}
          className={cx(fieldClass, 'py-3')}
        />
        <Problem id={`${reasonId}-error`} text={reasonError} />
      </div>
      <div className="flex flex-wrap gap-3">
        <button type="submit" className={cx(buttonVariants({ variant: 'danger', size: 'lg' }), 'w-full sm:w-auto sm:min-w-48')} data-testid="profile-work-remove-submit">
          Remove the work
        </button>
        {works.some((w) => w.cover) ? (
          <button type="submit" name="what" value="cover" className={cx(buttonVariants({ variant: 'secondary', size: 'lg' }), 'w-full sm:w-auto')} data-testid="profile-work-remove-cover">
            Remove only the cover picture
          </button>
        ) : null}
      </div>
    </form>
  );
}
