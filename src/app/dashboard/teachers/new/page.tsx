// /dashboard/teachers/new (milestone M09, In scope 1; plan §5.6): a student names a teacher. The
// teacher comes from the search palette in select mode; the lineage, the training periods and
// the display wish (DEFAULT D05) follow. The request is sent through relationships.request (a thin
// Server Action, plan §6.8) and waits as pending_teacher, seen only by the two of them and the
// reviewers (DEFAULT D03).
//
// ?resubmit=<id> corrects a declined request and sends it again (relationships.resubmit): the form
// starts with the request as it was sent, under the teacher's neutral reason. ?teacher=<slug>
// starts the form with that teacher chosen: the results of the search form this page offers
// without JavaScript (?q=, inside <noscript>) lead there, since the palette needs JavaScript.
//
// Reads the session, so the page renders per request.

import { randomUUID } from 'node:crypto';

import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { HowThisWorks } from '@/components/account/how-this-works';
import { ChecklistLink, loadChecklist } from '@/components/account/checklist-return';
import { LoadError } from '@/components/account/load-error';
import { NEW_TEACHER_LOAD_ERROR } from '@/components/account/load-errors/new-teacher';
import { PageRedirect } from '@/components/account/page-redirect';
import { NameText } from '@/components/account/person-names';
import { ArrowRightIcon } from '@/components/icons';
import { buttonVariants } from '@/components/ui/button-variants';
import { placeLine } from '@/lib/regions';
import { guardRoute } from '@/server/auth/web';
import { readFormResult } from '@/server/forms/flash';
import { pageRead, rpcErrorCode } from '@/server/rpc/form';
import { serverClient } from '@/server/rpc/server';
import type { RelationshipView } from '@/server/services/relationships';
import { REQUEST_FORM } from '../form-ids';
import { RequestForm } from './request-form';

export const instant = false;

export const metadata: Metadata = {
  title: 'Name a teacher',
  robots: { index: false },
};

type Search = Promise<Record<string, string | string[] | undefined>>;

const PAGE = '/dashboard/teachers/new';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9-]{1,120}$/;

const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : '');

/** A read that may answer 404 (a request that is not the account's, a profile that is not public): null then. */
async function orNotFound<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read;
  } catch (error) {
    if (rpcErrorCode(error) === 'NOT_FOUND' || rpcErrorCode(error) === 'BAD_REQUEST') return null;
    throw error;
  }
}

/** The values of a declined request, as the form's fields name them. */
function resubmitValues(view: RelationshipView): Record<string, string> {
  const values: Record<string, string> = { lineageId: view.lineage.id, periodCount: String(Math.max(view.periods.length, 1)) };
  view.periods.forEach((period, i) => {
    const [fromYear, fromMonth] = (period.from ?? '').split('-');
    const [toYear, toMonth] = (period.to ?? '').split('-');
    if (fromYear) values[`periods.${i}.fromYear`] = fromYear;
    if (fromMonth) values[`periods.${i}.fromMonth`] = String(Number(fromMonth));
    if (toYear) values[`periods.${i}.toYear`] = toYear;
    if (toMonth) values[`periods.${i}.toMonth`] = String(Number(toMonth));
    values[`periods.${i}.ongoing`] = period.ongoing ? 'on' : '';
    if (period.school) values[`periods.${i}.schoolId`] = period.school.id;
  });
  if (view.prefersDisplayPrimary) values.displayPrimary = 'on';
  if (view.note) values.note = view.note;
  return values;
}

function Shell({ children, lead }: { children: ReactNode; lead: ReactNode }) {
  return (
    <div className="mx-auto max-w-content px-page pt-6 pb-10 md:pt-11 md:pb-14">
      <div className="max-w-[46rem]">
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-6">
          <p className="eyebrow">
            <Link href="/dashboard/teachers" className="link inline-flex min-h-11 items-center">
              Your teachers
            </Link>
          </p>
          <ChecklistLink />
        </div>
        <h1 className="mt-2 font-display text-feature">Name a teacher</h1>
        <div className="mt-3 max-w-[60ch] text-ui text-fg-muted">{lead}</div>
        <div className="mt-8 grid gap-8">{children}</div>
      </div>
    </div>
  );
}

/** The words of the form that never change: rendered here, so the route's JavaScript does not carry them. */
const FIXED_WORDS = {
  // P2-2 (ADR 0080): the archivists are told, as "My city is missing" tells the admins.
  // Journey review 2026-11-26 (P2-2, ADR 0080): not on the site at all.
  notFound: (
    <p className="text-sm">
      <Link href="/dashboard/teachers/invite?from=search" className="link inline-flex min-h-11 items-center" data-testid="teacher-not-found">
        Not found? Add them
      </Link>
    </p>
  ),
  lineageMissing: (
    <p className="text-sm">
      <Link href="/dashboard/lineages/missing?next=%2Fdashboard%2Fteachers%2Fnew" className="link inline-flex min-h-11 items-center" data-testid="lineage-missing-link">
        My lineage is not listed
      </Link>
    </p>
  ),
  periodsHint: (
    <p className="max-w-[60ch] text-sm text-fg-muted">
      Give the year you started, and the month if you remember it. If you trained with this teacher at different times, add a period for each.
    </p>
  ),
  inviteNote:
    'is not on WingChunRoots yet. Your request is kept for them: it reaches them when they join and claim their profile, and reviewers check that claim first.',
  inviteHint:
    'We send one e-mail with a link to join and claim the profile. The link works for 14 days and only once. The address is used for nothing else and is deleted 30 days after the invitation ends. You can also send the invitation later from Your teachers.',
};

export default async function NewTeacherPage({ searchParams }: { searchParams: Search }) {
  const query = await searchParams;
  // The teacher chosen on a profile ("I trained with", docs/adr/0039-member-navigation.md) survives
  // signing in and onboarding: both come back to this address with it.
  const chosenSlug = SLUG.test(one(query.teacher)) ? one(query.teacher) : null;
  // ADR 0073: from the teacher's own invite link (/join/<slug>): kept through sign-in and onboarding.
  const fromInvite = chosenSlug !== null && one(query.from) === 'invite';
  const here = chosenSlug ? `${PAGE}?${new URLSearchParams({ teacher: chosenSlug, ...(fromInvite ? { from: 'invite' } : {}) })}` : PAGE;
  const guard = await guardRoute(PAGE, here);
  if (guard.redirectTo) return <PageRedirect to={guard.redirectTo} />;
  if (guard.forbidden) return <PageRedirect to="/sign-in" />;
  const resubmitId = UUID.test(one(query.resubmit)) ? one(query.resubmit) : null;
  const teacherSlug = !resubmitId && SLUG.test(one(query.teacher)) ? one(query.teacher) : null;
  const q = resubmitId ? '' : one(query.q).trim().slice(0, 100);
  const client = serverClient(await headers(), guard.principal);
  // Started beside the page's own reads: the heading's ChecklistLink then comes with the page, never after it.
  void loadChecklist();
  const retryHref = resubmitId ? `${PAGE}?resubmit=${resubmitId}` : PAGE;
  const loaded = await pageRead(
    Promise.all([
      client.relationships.options(),
      client.relationships.mine(),
      resubmitId ? orNotFound(client.relationships.get({ id: resubmitId })) : Promise.resolve(null),
      teacherSlug ? orNotFound(client.people.get({ slug: teacherSlug })) : Promise.resolve(null),
      q ? orNotFound(client.search.query({ q })) : Promise.resolve(null),
    ]),
  );
  if (!loaded) return <LoadError {...NEW_TEACHER_LOAD_ERROR} retryHref={retryHref} />;
  const [options, mine, declined, chosen, found] = loaded;

  if (!mine.hasProfile) {
    return (
      <Shell lead="A teacher confirms you by your name, so your profile comes first.">
        <div data-testid="needs-profile" className="grid justify-items-start gap-3 rounded-sm border-l-4 border-fg bg-surface-2 px-4 py-4">
          <p className="text-ui">Your profile is not set up yet. Add your name, then come back to name your teacher.</p>
          <Link href={`/onboarding?next=${encodeURIComponent(here)}`} className={buttonVariants({ variant: 'primary', size: 'lg' })}>
            Set up your profile
            <ArrowRightIcon />
          </Link>
        </div>
      </Shell>
    );
  }

  if (resubmitId && (!declined || !declined.can.resubmit)) {
    return (
      <Shell lead="Correct a declined request and send it again.">
        <div data-testid="resubmit-closed" className="grid justify-items-start gap-3 rounded-sm bg-surface-2 px-4 py-4">
          <p className="max-w-[56ch] text-ui text-fg-muted">
            This request can&apos;t be sent again: it was answered, withdrawn or sent again already, or it isn&apos;t yours. Your requests and their
            state are on Your teachers.
          </p>
          <Link href="/dashboard/teachers#requests" className={buttonVariants({ variant: 'secondary' })}>
            Your teachers
            <ArrowRightIcon />
          </Link>
        </div>
      </Shell>
    );
  }

  const initial = await readFormResult(REQUEST_FORM, query.outcome);
  const formOptions = {
    lineages: options.lineages.map((lineage) => ({ id: lineage.id, name: lineage.name })),
    schools: options.schools,
    earliestYear: options.earliestYear,
    maxPeriods: options.maxPeriods,
  };
  // A new key for every page: a refused submit keeps it (nothing was recorded under it), a sent one
  // replays (plan §5.6).
  const idempotencyKey = randomUUID();

  if (declined) {
    return (
      <Shell lead="Correct the request and send it again. The teacher sees it as a new request.">
        <div data-testid="rejection-reason" className="grid gap-1 rounded-sm border-l-4 border-fg bg-surface-2 px-4 py-3 text-ui">
          <p className="font-semibold">
            <NameText name={declined.teacher.name} /> declined the request
          </p>
          <p>{declined.rejection?.text ?? 'Some details need correcting. Check the request and send it again.'}</p>
        </div>
        <RequestForm
          options={formOptions}
          relationshipId={declined.id}
          fixedTeacher={{ name: declined.teacher.name.value, lang: declined.teacher.name.lang, where: declined.lineage.name }}
          prefill={resubmitValues(declined)}
          idempotencyKey={idempotencyKey}
          initial={initial}
          {...FIXED_WORDS}
        />
      </Shell>
    );
  }

  const prefill: Record<string, string> =
    chosen && !chosen.isOwn
      ? {
          teacherId: chosen.id,
          teacherName: chosen.displayName,
          teacherLang: 'und-Latn',
          teacherWhere: placeLine({ city: chosen.cityName, countryCode: chosen.countryCode, lineage: chosen.lineages[0]?.name }),
          // No confirmed link, no lineage of their own: the form asks for one (M09 review, screens-7).
          teacherHasLineage: chosen.lineages.length > 0 ? 'yes' : 'no',
          // ADR 0056: not on WingChunRoots yet, so the request goes with an invitation.
          teacherInvitable: !chosen.limited && chosen.claimState === 'unclaimed' && chosen.kind === 'living' && chosen.lifeStatus !== 'deceased' ? 'yes' : 'no',
          // ADR 0073: the teacher whose invite link brought the student; marks the request only for them.
          ...(fromInvite ? { viaInviteFor: chosen.id } : {}),
        }
      : {};

  return (
    <Shell
      lead={
        <>
          {fromInvite && chosen && !chosen.isOwn ? (
            <p>
              You came from the invite link of <NameText name={{ value: chosen.displayName, lang: 'und-Latn' }} />. Say when you train with them and send the request; they confirm it.
            </p>
          ) : (
            <p>Find your teacher by name, then ask them to confirm that they taught you.</p>
          )}
          <HowThisWorks className="mt-1">
            <p>Each teacher answers their own request; one teacher&apos;s answer never confirms another.</p>
            <p>Not on WingChunRoots, or no longer alive? Choose “Not found? Add them”.</p>
          </HowThisWorks>
        </>
      }
    >
      <noscript>
        <form method="get" action={PAGE} role="search" className="grid gap-3 rounded-sm border border-border-subtle p-4">
          <label htmlFor="find-teacher" className="text-sm font-semibold">
            Your teacher&apos;s name
          </label>
          <input
            id="find-teacher"
            name="q"
            defaultValue={q}
            autoComplete="off"
            maxLength={100}
            className="block min-h-12 w-full rounded-sm border border-border-strong bg-surface-1 px-4 text-field text-fg"
          />
          <div>
            <button type="submit" className={buttonVariants({ variant: 'secondary' })}>
              Search
            </button>
          </div>
          {found ? (
            found.people.length === 0 ? (
              <p className="text-sm text-fg-muted">No public profile matches that name.</p>
            ) : (
              <ul className="grid gap-1">
                {found.people.map((hit) => (
                  <li key={hit.id}>
                    <a href={`${PAGE}?teacher=${encodeURIComponent(hit.slug)}`} className="link inline-flex min-h-11 items-center gap-2">
                      <NameText name={hit.displayName} />
                      <span className="text-sm text-fg-muted">{placeLine({ city: hit.city, countryCode: hit.countryCode, lineage: hit.lineageName })}</span>
                    </a>
                  </li>
                ))}
              </ul>
            )
          ) : null}
        </form>
      </noscript>
      <RequestForm options={formOptions} prefill={prefill} idempotencyKey={idempotencyKey} initial={initial} {...FIXED_WORDS} />
    </Shell>
  );
}
