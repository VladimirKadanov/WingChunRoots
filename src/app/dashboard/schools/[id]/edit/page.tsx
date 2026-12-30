// /dashboard/schools/[id]/edit (milestone M11, In scope 2): the school form for one of the Sifu's
// schools (schools.update, a thin Server Action). "Find a city or town" reloads this page with
// ?city=, whose matches the city list shows first. A save goes back to the school's page
// (?saved=1); a refusal stays here with the fields. Only the account that listed the school reaches
// it. Reads the session, so it renders per request.

import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Link from 'next/link';

import { LoadError } from '@/components/account/load-error';
import { SCHOOL_LOAD_ERROR } from '@/components/account/load-errors/school';
import { PageRedirect } from '@/components/account/page-redirect';
import { guardRoute } from '@/server/auth/web';
import { readFormResult } from '@/server/forms/flash';
import { mapStyles } from '@/server/geo/map-styles';
import { pageRead, rpcErrorCode } from '@/server/rpc/form';
import { serverClient } from '@/server/rpc/server';
import { FormMessage } from '@/components/account/fields';
import { LatinName } from '@/components/lineage/person-name';
import { buttonVariants } from '@/components/ui/button-variants';
import { IDLE } from '@/lib/form-state';
import { setCoManagerAction } from '../../actions';
import { coManagerForm, SCHOOL_FORM } from '../../form-ids';
import { CitySearch, EditorShell, SchoolNotFound } from '../../parts';
import { SchoolForm } from '../../school-form';

export const instant = false;

export const metadata: Metadata = {
  title: 'Edit your school',
  robots: { index: false },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function SchoolEditPage({ params, searchParams }: Props) {
  const { id } = await params;
  const valid = UUID.test(id);
  const page = `/dashboard/schools/${valid ? id : ''}`;
  const guard = await guardRoute(valid ? `${page}/edit` : page);
  if (guard.redirectTo) return <PageRedirect to={guard.redirectTo} />;
  if (guard.forbidden) return <PageRedirect to="/sign-in" />;
  const query = await searchParams;
  const city = typeof query.city === 'string' ? query.city.trim().slice(0, 100) || null : null;
  const client = serverClient(await headers(), guard.principal);

  let missing = !valid;
  const editor = valid
    ? await pageRead(
        client.schools.edit({ id, city }).catch((error: unknown) => {
          if (rpcErrorCode(error) === 'NOT_FOUND' || rpcErrorCode(error) === 'BAD_REQUEST') {
            missing = true;
            return null;
          }
          throw error;
        }),
      )
    : null;
  if (missing || (editor && !editor.school)) return <SchoolNotFound />;
  if (!editor) return <LoadError {...SCHOOL_LOAD_ERROR} retryHref={`${page}/edit`} />;
  const school = editor.school!;
  const formOutcome = await readFormResult(SCHOOL_FORM, query.outcome);
  // Tester feedback 2026-12-16 (ADR 0098): the instructors who may manage the listing too.
  const coManagers = editor.coManagers ?? [];
  const coManagerResults = new Map(await Promise.all(coManagers.map(async (c) => [c.personId, await readFormResult(coManagerForm(c.personId), query.outcome)] as const)));
  const coManagerDone = query.coManager === 'added' ? 'They can manage this listing now.' : query.coManager === 'removed' ? 'They no longer manage this listing.' : null;

  return (
    <EditorShell
      title={`Edit ${school.name}`}
      lead={
        <>
          {editor.coManaging ? 'You manage this listing with the account that listed it: it chooses the instructors, and its plan decides the pin. ' : null}
          {school.status === 'active' ? 'The school stays listed while you edit it; a saved change shows at once. ' : null}
          <span className="block">
            <Link href={page} className="link inline-flex min-h-11 items-center">
              Back to the listing
            </Link>
          </span>
        </>
      }
    >
      <CitySearch action={`${page}/edit`} query={city} />
      <SchoolForm
        school={{
          id: school.id,
          name: school.name,
          placeId: school.placeId,
          locationPrivacy: school.locationPrivacy,
          addressLine: school.addressLine,
          point: school.point,
          websiteUrl: school.websiteUrl,
          contactEmail: school.contactEmail,
          contactPhone: school.contactPhone,
          description: school.description,
          formsTaught: school.formsTaught,
          instructorIds: school.instructorIds,
        }}
        places={editor.places}
        cityQuery={city}
        forms={editor.forms}
        instructorOptions={editor.instructorOptions}
        styles={mapStyles()}
        idempotencyKey={null}
        initial={formOutcome}
      />
      {coManagers.length > 0 ? (
        <section id="co-managers" aria-labelledby="co-managers-heading" className="mt-10 grid gap-4 border-t border-border-subtle pt-6">
          <h2 id="co-managers-heading" className="font-display text-2xl">
            Who manages this listing
          </h2>
          <p className="max-w-[60ch] text-ui text-fg-muted">
            Instructors of this school with their own account can manage the listing with you: edit it and its schedule, answer trial lesson requests and confirm it. Your plan still decides
            the pin.
          </p>
          {coManagerDone ? (
            <p role="status" className="text-ui" data-testid="co-manager-outcome">
              {coManagerDone}
            </p>
          ) : null}
          <ul className="grid gap-3" data-testid="co-managers">
            {coManagers.map((c) => {
              const formId = coManagerForm(c.personId);
              const result = coManagerResults.get(c.personId) ?? null;
              return (
                <li key={c.personId} className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle pb-3">
                  <span>
                    <LatinName name={c.name} />
                    <span className="block text-sm text-fg-muted">{c.canManage ? 'Manages this listing' : 'Instructor'}</span>
                  </span>
                  <form id={formId} action={setCoManagerAction.bind(null, IDLE)} className="grid gap-2">
                    {result?.status === 'error' ? <FormMessage form={formId} state={result} single /> : null}
                    <input type="hidden" name="schoolId" value={school.id} />
                    <input type="hidden" name="personId" value={c.personId} />
                    <input type="hidden" name="canManage" value={c.canManage ? 'no' : 'yes'} />
                    <button type="submit" className={buttonVariants({ variant: c.canManage ? 'ghost' : 'secondary' })} data-testid="co-manager-toggle">
                      {c.canManage ? 'Stop them managing' : 'Let them manage'}
                    </button>
                  </form>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </EditorShell>
  );
}
