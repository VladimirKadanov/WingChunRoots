// The way back to the dashboard's checklist ("Get started", or "Get set up to teach" for a Sifu;
// src/server/services/next-steps.ts) from the pages of its step "Name your teacher" (owner request
// 2026-12-29). A new member who named a teacher, above all one who is not registered yet, ended on
// Your teachers with nothing that led back to the steps. While a step is open:
//   - ChecklistLink: a quiet link beside the page's own way up, on a page of the step;
//   - ChecklistReturn: under the note that says what was sent, how far the checklist is, the next
//     step and the way back.
// Neither shows once every step is done. Server components with no client code. A failed read
// leaves them out and never breaks the page.

import { headers } from 'next/headers';
import Link from 'next/link';
import { cache } from 'react';

import { ArrowRightIcon } from '@/components/icons';
import { buttonVariants } from '@/components/ui/button-variants';
import { getRequestPrincipal } from '@/server/auth/web';
import { serverClient } from '@/server/rpc/server';
import type { NextStep } from '@/server/services/next-steps';

/** The checklist's place on the dashboard (it can stand below the lists there). */
const CHECKLIST = '/dashboard#next-steps';

export interface Checklist {
  title: string;
  steps: NextStep[];
}

/** The dashboard card's heading. */
export const checklistTitle = (sifu: boolean) => (sifu ? 'Get set up to teach' : 'Get started');

/** The signed-in account's checklist while a step is open; null otherwise. One read per request. */
export const loadChecklist = cache(async (): Promise<Checklist | null> => {
  try {
    const overview = await serverClient(await headers(), await getRequestPrincipal()).dashboard.overview();
    return overview.nextSteps.some((step) => !step.done) ? { title: checklistTitle(overview.sifu !== null), steps: overview.nextSteps } : null;
  } catch {
    return null;
  }
});

export async function ChecklistLink() {
  if (!(await loadChecklist())) return null;
  return (
    <Link href={CHECKLIST} className="link inline-flex min-h-11 items-center text-sm" data-testid="checklist-link">
      Back to your checklist
    </Link>
  );
}

export function ChecklistReturn({ checklist }: { checklist: Checklist }) {
  const next = checklist.steps.find((step) => !step.done)!;
  return (
    <section aria-labelledby="checklist-return-heading" data-testid="checklist-return" className="grid justify-items-start gap-3 rounded-sm border border-border-subtle bg-surface-2 px-4 py-4">
      <h2 id="checklist-return-heading" className="text-ui font-semibold">
        {checklist.title}: {checklist.steps.filter((step) => step.done).length} of {checklist.steps.length} done
      </h2>
      <p className="text-sm text-fg-muted">
        Next:{' '}
        <Link href={next.href} className="link">
          {next.label}
        </Link>
      </p>
      <Link href={CHECKLIST} className={buttonVariants({ variant: 'primary' })}>
        Back to your checklist
        <ArrowRightIcon />
      </Link>
    </section>
  );
}
