// /dashboard/profile, "Your profile" (milestone M07, In scope 1; plan §5.3): the account edits its
// own person: names in any script, a short biography, country, city, the year training started and
// whether the profile is public. Data from profile.get; saved through the profile.update procedure
// by a thin Server Action (./actions.ts). Records kept by the archive are corrected by archivists
// (M10a). ADR 0047: the links of a featured profile (profile.links, profile.setLinks) below the
// editor; ADR 0050: the videos (profile.videos, profile.setVideos); ADR 0049: the Supporter badge choice (profile.supporter, profile.setSupporter) below them;
// ADR 0107: the home page's daily draw (profile.homePicks, profile.setHomePicks);
// ADR 0100: the books and articles (profile.bibliography, bibliography.*), free for every account. Reads the session: rendered per request.

import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Link from 'next/link';

import { ChecklistLink, loadChecklist } from '@/components/account/checklist-return';
import { LoadError } from '@/components/account/load-error';
import { PROFILE_LOAD_ERROR } from '@/components/account/load-errors/profile';
import { PageRedirect } from '@/components/account/page-redirect';
import { BibliographyEditor } from '@/components/bibliography/bibliography-editor';
import { english } from '@/components/bibliography/citation';
import { addFormId, editFormId, SEARCH_PARAM, tieFormId, untieFormId } from '@/components/bibliography/form-ids';
import { KeepTyped } from '@/components/forms/keep-typed';
import { buttonVariants } from '@/components/ui/button-variants';
import { BIO_MARKS_HINT } from '@/lib/bio-hint';
import type { FormState } from '@/lib/form-state';
import type { ProfileFormValues } from '@/lib/profile-form';
import { guardRoute } from '@/server/auth/web';
import { readFormResult } from '@/server/forms/flash';
import { pageRead } from '@/server/rpc/form';
import { serverClient } from '@/server/rpc/server';
import { addProfileWorkAction, saveProfileWorkAction, tieProfileWorkAction, untieProfileWorkAction } from './actions';
import { PROFILE_HOME_PICKS_FORM, PROFILE_LINKS_FORM, PROFILE_SUPPORTER_FORM, PROFILE_VIDEOS_FORM, PROFILE_WORKS_PREFIX } from './form-ids';
import { LinksForm } from './links-form';
import { ProfileEditor } from './profile-editor';
import { SupporterForm } from './supporter-form';
import { HomePicksForm } from './home-picks-form';
import { VideosForm } from './videos-form';

export const instant = false;

export const metadata: Metadata = {
  title: 'Your profile',
  robots: { index: false },
};

type Search = Promise<Record<string, string | string[] | undefined>>;

/** What the last books-and-articles change did (the `works-done` of the address, ADR 0100). */
const WORKS_DONE: Readonly<Record<string, string>> = {
  added: 'The work is added to the catalogue and to your profile.',
  'added-no-cover': 'The work is added to the catalogue and to your profile, but its cover picture could not be used. Open Change under the work to choose another picture.',
  saved: 'The work is saved.',
  tied: 'The work is added to your profile.',
  untied: 'The work is off your profile. It stays in the catalogue.',
};

/** Without JavaScript Edit cannot open a row of names on a phone, so every row is drawn open there. */
const FOLD_NOSCRIPT_CSS =
  '@media (width < 48rem) { [data-name-fold-summary] { display: none !important; } [data-name-fold-body] { display: grid !important; } }';

/** The editor's long texts: rendered from here, so the route's JavaScript does not carry them. */
const EDITOR_HINTS = {
  namesHint:
    'Add your name in every script people may search for. One name in Latin letters is your display name; the others, such as Chinese characters, Jyutping, pinyin or Cyrillic, are optional and help people find you.',
  visibilityHint:
    'A private profile is seen only by the people involved in your links and by the reviewers. A public profile appears in search and on its own page. A confirmed link is shown publicly only when both people in it have chosen this; until then you still see it on your dashboard. You can change this at any time; unticking it also withdraws your consent to publication.',
  schoolHint:
    'Your school’s page can list its members. You appear there only if you tick this and your profile is public, at the schools where a confirmed teacher of yours teaches or that your training names.',
  cityHint: 'Type a few letters, in any spelling: Plovdiv, Пловдив.',
  bioHint: `A few sentences about your training, for your public profile. Write it in English for now. ${BIO_MARKS_HINT}`,
  previewHint: 'Choose a name in Latin letters as your display name to see it here.',
};

export default async function ProfilePage({ searchParams }: { searchParams: Search }) {
  const guard = await guardRoute('/dashboard/profile');
  if (guard.redirectTo) return <PageRedirect to={guard.redirectTo} />;
  if (guard.forbidden) return <PageRedirect to="/sign-in" />;
  const query = await searchParams;
  const client = serverClient(await headers(), guard.principal);
  const view = await pageRead(client.profile.get());
  if (!view) return <LoadError {...PROFILE_LOAD_ERROR} retryHref="/dashboard/profile" />;

  if (!view.profile) {
    return (
      <div className="mx-auto max-w-content px-page pt-6 pb-10 md:pt-11 md:pb-14">
        <div className="max-w-[46rem]">
          <p className="eyebrow">Dashboard</p>
          <h1 className="mt-2 font-display text-feature">Your profile</h1>
          <p className="mt-3 max-w-[56ch] text-fg-muted">You have not set up your profile yet. It takes a minute: your name, and anything else you want to add.</p>
          <p className="mt-6">
            <Link href="/onboarding?next=%2Fdashboard%2Fprofile" className={buttonVariants({ variant: 'primary', size: 'lg' })}>
              Set up your profile
            </Link>
          </p>
        </div>
      </div>
    );
  }

  // Started beside the page's own reads: the heading's ChecklistLink then comes with the page, never after it.
  void loadChecklist();
  const { profile, options } = view;
  const worksQuery = typeof query[SEARCH_PARAM] === 'string' ? query[SEARCH_PARAM].slice(0, 200) : '';
  const [links, linksResult, supporter, supporterResult, videos, videosResult, works, homePicks, homePicksResult] = await Promise.all([
    pageRead(client.profile.links()),
    readFormResult(PROFILE_LINKS_FORM, query.outcome),
    pageRead(client.profile.supporter()),
    readFormResult(PROFILE_SUPPORTER_FORM, query.outcome),
    pageRead(client.profile.videos()),
    readFormResult(PROFILE_VIDEOS_FORM, query.outcome),
    pageRead(client.profile.bibliography()),
    pageRead(client.profile.homePicks()),
    readFormResult(PROFILE_HOME_PICKS_FORM, query.outcome),
  ]);
  const worksHits = works && worksQuery.trim() ? ((await pageRead(client.bibliography.search({ q: worksQuery, personId: works.personId })))?.hits ?? []) : null;
  const worksStates = new Map<string, FormState>();
  for (const id of [
    addFormId(PROFILE_WORKS_PREFIX),
    ...(works?.works ?? []).flatMap((w) => [editFormId(PROFILE_WORKS_PREFIX, w.id), untieFormId(PROFILE_WORKS_PREFIX, w.id)]),
    ...(worksHits ?? []).map((h) => tieFormId(PROFILE_WORKS_PREFIX, h.id)),
  ]) {
    const result = await readFormResult(id, query.outcome);
    if (result) worksStates.set(id, result);
  }
  const worksDone = WORKS_DONE[String(query['works-done'])] ?? null;
  const initialValues: ProfileFormValues = {
    names: profile.names.map((n) => ({
      value: n.value,
      writing: `${n.script}|${n.lang}|${n.romanization ?? ''}`,
      kind: n.kind === 'alias' ? 'alias' : 'name',
    })),
    primary: profile.names.findIndex((n) => n.isPrimary),
    bio: profile.bio?.body ?? '',
    bioLang: profile.bio?.lang ?? 'en',
    countryCode: profile.countryCode ?? '',
    placeId: profile.placeId ?? '',
    trainingStartYear: profile.trainingStartYear === null ? '' : String(profile.trainingStartYear),
    showPublicly: profile.visibility === 'public',
    listOnSchoolPage: profile.listOnSchoolPage,
  };
  // A profile staff hold is hidden whatever the box says: the box shows what the owner chose, for the restore.
  if (profile.takenDown) initialValues.showPublicly = profile.wantsPublic;

  return (
    <div className="mx-auto max-w-content px-page pt-6 pb-10 md:pt-11 md:pb-14">
      <div className="max-w-[46rem]">
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-6">
          <p className="eyebrow">Dashboard</p>
          <ChecklistLink />
        </div>
        <h1 className="mt-2 font-display text-feature">Your profile</h1>
        <p className="mt-3 max-w-[60ch] text-fg-muted">
          How you are recorded: your names, a few words about you, and whether anyone can find your profile.
        </p>
        {profile.takenDown ? (
          <p role="status" className="mt-5 max-w-[60ch] rounded-md border border-border-strong bg-surface-1 px-4 py-3 text-ui">
            <strong className="font-medium">Hidden by the moderators.</strong> Your profile is off the public pages for now. You and the people involved in
            your links can still open it, and you can keep editing it. The reason was sent to you as a notice.
          </p>
        ) : null}
        {/* Each part of the page is saved on its own: what is typed in the others stays (walkthrough 2026-12-27). */}
        <KeepTyped stamp={`${String(query['works-done'])}-${String(query.outcome)}`} note="What you typed in the other parts of this page is still there. It is not saved yet." />
        <div className="mt-8">
          <ProfileEditor
            initialValues={initialValues}
            options={options}
            publicLink={
              profile.visibility === 'public' ? (
                <p className="text-sm">
                  <a href={`/people/${profile.slug}`} className="link inline-flex min-h-11 items-center">
                    See your public profile
                  </a>
                </p>
              ) : null
            }
            hints={{ ...EDITOR_HINTS, yearHint: `Four digits, from 1900 to ${options.latestStartYear}.` }}
            initial={await readFormResult('profile', query.outcome)}
          />
          <noscript>
            <style>{FOLD_NOSCRIPT_CSS}</style>
          </noscript>
        </div>
        {links ? (
          <div className="mt-10 border-t border-border-subtle pt-8">
            <LinksForm links={links.links} allowed={links.allowed} limit={links.limit} initial={linksResult} />
          </div>
        ) : null}
        {videos && (videos.limit > 0 || videos.videos.length > 0) ? (
          <div className="mt-10 border-t border-border-subtle pt-8">
            <VideosForm videos={videos.videos} limit={videos.limit} initial={videosResult} />
          </div>
        ) : null}
        {works ? (
          <div className="mt-10 border-t border-border-subtle pt-8">
            <BibliographyEditor
              t={english}
              locale="en"
              view={works}
              forms={{ prefix: PROFILE_WORKS_PREFIX, page: '/dashboard/profile', add: addProfileWorkAction, save: saveProfileWorkAction, tie: tieProfileWorkAction, untie: untieProfileWorkAction }}
              states={worksStates}
              query={worksQuery}
              hits={worksHits}
              done={worksDone}
              headingClassName="font-display text-section"
            />
          </div>
        ) : null}
        {homePicks ? (
          <div className="mt-10 border-t border-border-subtle pt-8">
            <HomePicksForm join={homePicks.join} ready={homePicks.ready} initial={homePicksResult} />
          </div>
        ) : null}
        {supporter && (supporter.allowed || supporter.show) ? (
          <div className="mt-10 border-t border-border-subtle pt-8">
            <SupporterForm show={supporter.show} allowed={supporter.allowed} publicProfile={profile.visibility === 'public'} initial={supporterResult} />
          </div>
        ) : null}
        <p className="mt-10 flex flex-wrap gap-x-5 border-t border-border-subtle pt-5 text-ui">
          <Link href="/account/privacy" className="link inline-flex min-h-11 items-center">
            Privacy and consents
          </Link>
          <Link href="/dashboard" className="link inline-flex min-h-11 items-center">
            Back to your dashboard
          </Link>
        </p>
      </div>
    </div>
  );
}
