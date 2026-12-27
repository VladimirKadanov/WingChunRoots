// "Is this the author?" (tester feedback 2026-12-27, docs/adr/0104-library-authors-photo-details.md): under a
// work, for the staff who keep the archive, the records whose name one of its printed authors matches
// and that are not tied to it yet. Each is linked only by its own button, because two people can
// share a name; the years and the address tell them apart. A member's own profile is named without a
// button: only its owner adds works to it. A Server Component: no JavaScript.

import { NameText } from '@/components/account/person-names';
import { buttonVariants } from '@/components/ui/button-variants';
import { cx } from '@/lib/cx';
import { type FormState, IDLE } from '@/lib/form-state';
import type { AuthorMatch } from '@/server/services/bibliography-authors';
import { type Action, Message } from './bibliography-editor';
import type { Translate } from './citation';
import { authorFormId } from './form-ids';

export function AuthorMatches({
  t,
  prefix,
  entryId,
  matches,
  states,
  link,
  back,
}: {
  t: Translate;
  prefix: string;
  entryId: string;
  matches: readonly AuthorMatch[];
  states: ReadonlyMap<string, FormState>;
  link: Action;
  /** The slug of the record's page the form was sent from, if it is one. */
  back?: string;
}) {
  if (matches.length === 0) return null;
  return (
    <div className="grid gap-2 rounded-sm border border-border-strong p-3" data-testid="works-author-matches">
      <p className="text-sm font-semibold">{t('Is this the author?')}</p>
      <p className="text-sm text-fg-muted">{t('A profile with the name of an author is on the record. Check that it is the same person, then link it: the work then shows on that profile too.')}</p>
      <ul className="grid gap-2">
        {matches.map(({ person, canLink }) => {
          const form = authorFormId(prefix, entryId, person.id);
          return (
            <li key={person.id} className="flex flex-wrap items-center gap-x-4 gap-y-1" data-testid="works-author-match" data-record={person.slug}>
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-ui">
                <a href={`/admin/review/records/${person.slug}`} className="link inline-flex min-h-11 items-center">
                  <NameText name={person.name} />
                </a>
                {person.original ? <NameText name={person.original} /> : null}
                {person.dates ? <span className="text-sm text-fg-muted">{person.dates}</span> : null}
                <code className="text-sm text-fg-muted" translate="no">
                  {person.slug}
                </code>
              </span>
              {canLink ? (
                <form id={form} action={link.bind(null, IDLE)} noValidate className="grid gap-2">
                  <Message t={t} form={form} state={states.get(form) ?? IDLE} />
                  <input type="hidden" name="personId" value={person.id} />
                  <input type="hidden" name="entryId" value={entryId} />
                  {back ? <input type="hidden" name="slug" value={back} /> : null}
                  <button type="submit" className={cx(buttonVariants({ variant: 'secondary', size: 'sm' }), 'min-h-11')} data-testid="works-link-author">
                    {t('Link as the author')}
                  </button>
                </form>
              ) : (
                <span className="text-sm text-fg-muted">{t('A member’s own profile: only they add works to it.')}</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
