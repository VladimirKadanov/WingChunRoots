// The parts of the system a record learned and taught (owner decision 2026-12-12,
// docs/adr/0095-part-links.md): a weapon or a form one person taught another, apart from the lineage,
// so two masters can each have taught the other. Added from a lineage's "Add a link" with "Part
// taught"; ended here with a reason (kept, never deleted). A Server Component posting to a thin
// Server Action (src/app/admin/archive/record-actions.ts); a refusal comes back through the page.

import Link from 'next/link';

import type { AdminT } from '@/components/admin/i18n/translate';
import { FormMessage } from '@/components/account/fields';
import { TextAreaField } from '@/components/account/textarea-field';
import { confirmFirst } from '@/components/confirm/confirm-first';
import { buttonVariants } from '@/components/ui/button-variants';
import { type FormState, IDLE } from '@/lib/form-state';
import type { ArchivePart } from '@/server/services/archive-parts';
import { RECORD_PART_END_FORM } from '../../../archive/form-ids';
import { endRecordPartAction } from '../../../archive/record-actions';

const certaintyWord = (t: AdminT, c: ArchivePart['certainty']) =>
  c === 'documented' ? t('Documented') : c === 'traditional' ? t('Traditional account') : t('Disputed by historians');

function years(t: AdminT, part: ArchivePart): string {
  if (part.fromYear === null) return t('Years not known');
  if (part.toYear === null || part.toYear === part.fromYear) return String(part.fromYear);
  return `${part.fromYear}–${part.toYear}`;
}

export function PartsSection({ t, slug, parts, results }: { t: AdminT; slug: string; parts: ArchivePart[]; results: Map<string, FormState> }) {
  return (
    <section aria-labelledby="record-parts" className="grid gap-2" data-testid="record-parts">
      <h2 id="record-parts" className="font-display text-2xl">
        {t('Parts of the system')}
      </h2>
      <p className="max-w-[60ch] text-ui text-fg-muted">{t('A weapon or a form taught apart from the lineage. Shown on both profiles, not in the tree.')}</p>
      <ul className="grid gap-1">
        {parts.map((part) => {
          const form = `${RECORD_PART_END_FORM}-${part.id}`;
          const state = results.get(part.id) ?? IDLE;
          return (
            <li key={part.id} data-part={part.id} className="grid gap-2 border-b border-border-subtle py-2">
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-semibold">{part.part}</span>
                <span className="text-sm text-fg-muted">{part.role === 'taught' ? t('Taught to') : t('Learned from')}</span>
                <Link href={`/admin/review/records/${part.other.slug}`} className="link inline-flex min-h-11 items-center" translate="no" lang="und-Latn">
                  {part.other.displayName}
                </Link>
                <span className="text-sm text-fg-muted">
                  {years(t, part)} · {certaintyWord(t, part.certainty)}
                </span>
              </p>
              {part.endable ? (
                <details open={state.status === 'error'}>
                  <summary className="link inline-flex min-h-11 cursor-pointer items-center">{t('End this part')}</summary>
                  <form id={form} action={endRecordPartAction.bind(null, IDLE)} noValidate {...confirmFirst({ title: t('End this part?'), text: t('It leaves both profiles and cannot be opened again. Your reason is kept.'), yes: t('End this part'), no: t('Go back') })} className="mt-2 grid gap-3" data-testid="record-part-end-form">
                    <FormMessage form={form} state={state} single />
                    <input type="hidden" name="partId" value={part.id} />
                    <input type="hidden" name="slug" value={slug} />
                    <TextAreaField
                      form={form}
                      name="reason"
                      label={t('Reason for ending this part')}
                      maxLength={2000}
                      rows={2}
                      defaultValue={state.values?.reason}
                      hint={t('Required. The part leaves both profiles; your reason is kept.')}
                      state={state}
                      className="max-w-[40rem]"
                    />
                    <div>
                      <button type="submit" className={buttonVariants({ variant: 'secondary', size: 'lg' })} data-testid="record-part-end">
                        {t('End this part')}
                      </button>
                    </div>
                  </form>
                </details>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
