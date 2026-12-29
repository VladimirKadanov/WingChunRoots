'use server';

// The profile editor's Server Action (milestone M07, In scope 1): a thin wrapper over the
// profile.update procedure (src/server/rpc/parity.ts). It reads the posted fields
// (src/lib/profile-form.ts), calls the procedure, drops the account's own public cache entry with
// updateTag (plan §6.4: the procedure has already expired it with revalidateTag), and answers the
// form, with or without JavaScript (src/server/forms/flash.ts). ADR 0047: the links of a featured
// profile (profile.setLinks), from a Server Component form whose outcome the page shows.

import { refresh } from 'next/cache';
import { headers } from 'next/headers';
import { redirect, unstable_rethrow } from 'next/navigation';

import { addFormId, editFormId, SEARCH_PARAM, tieFormId, untieFormId } from '@/components/bibliography/form-ids';
import { postedCover, postedWork, workInput } from '@/lib/bibliography-form';
import { type FormState, outcomeTarget } from '@/lib/form-state';
import { flattenValues, formFieldOf, profileFormFromData, toUpdateInput } from '@/lib/profile-form';
import { getRequestPrincipal } from '@/server/auth/web';
import { invalidatePublic, personTag } from '@/server/cache';
import { formResult, keepFormResult } from '@/server/forms/flash';
import { formStateFromFailure, rpcErrorCode } from '@/server/rpc/form';
import { serverClient } from '@/server/rpc/server';
import { PROFILE_HOME_PICKS_FORM, PROFILE_LINKS_FORM, PROFILE_SUPPORTER_FORM, PROFILE_VIDEOS_FORM, PROFILE_WORKS_PREFIX } from './form-ids';

const LINK_ROWS = 5;

export async function saveProfileAction(_previous: FormState, form: FormData): Promise<FormState> {
  return formResult({ form: 'profile', page: '/dashboard/profile' }, await saveProfile(form));
}

async function saveProfile(form: FormData): Promise<FormState> {
  const values = profileFormFromData(form);
  try {
    const result = await serverClient(await headers(), await getRequestPrincipal()).profile.update(toUpdateInput(values));
    invalidatePublic([personTag(result.profile.personId)], 'server-action');
    refresh();
    const saved = {
      names: result.profile.names.map((n) => ({
        value: n.value,
        writing: `${n.script}|${n.lang}|${n.romanization ?? ''}`,
        kind: n.kind === 'alias' ? ('alias' as const) : ('name' as const),
      })),
      primary: result.profile.names.findIndex((n) => n.isPrimary),
      bio: result.profile.bio?.body ?? '',
      bioLang: result.profile.bio?.lang ?? 'en',
      countryCode: result.profile.countryCode ?? '',
      placeId: result.profile.placeId ?? '',
      trainingStartYear: result.profile.trainingStartYear === null ? '' : String(result.profile.trainingStartYear),
      showPublicly: result.profile.wantsPublic,
      listOnSchoolPage: result.profile.listOnSchoolPage,
    };
    const visibility = result.visibilityChanged
      ? result.profile.visibility === 'public'
        ? ' Your profile is now public.'
        : ' Your profile is now private.'
      : '';
    return { status: 'done', message: `Your profile is saved.${visibility}`, values: flattenValues(saved) };
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') redirect('/sign-in?next=%2Fdashboard%2Fprofile');
    if (rpcErrorCode(error) === 'NOT_FOUND') redirect('/onboarding');
    const state = formStateFromFailure(error, flattenValues(values));
    if (state.fields) state.fields = Object.fromEntries(Object.entries(state.fields).map(([k, v]) => [formFieldOf(k), v]));
    return state;
  }
}

/** "Save links" (profile.setLinks): the rows in order, empty ones left out. */
export async function saveProfileLinksAction(_previous: FormState, form: FormData): Promise<void> {
  const values: Record<string, string> = {};
  const rows: { label: string; url: string; row: number }[] = [];
  for (let i = 0; i < LINK_ROWS; i++) {
    const label = String(form.get(`links.${i}.label`) ?? '').slice(0, 240);
    const url = String(form.get(`links.${i}.url`) ?? '').slice(0, 1000);
    values[`links.${i}.label`] = label;
    values[`links.${i}.url`] = url;
    if (label.trim() || url.trim()) rows.push({ label, url, row: i });
  }
  const place = { form: PROFILE_LINKS_FORM, page: '/dashboard/profile', anchor: `${PROFILE_LINKS_FORM}-message` };
  let state: FormState;
  try {
    const result = await serverClient(await headers(), await getRequestPrincipal()).profile.setLinks({ links: rows.map(({ label, url }) => ({ label, url })) });
    refresh();
    state = { status: 'done', message: result.links.length === 0 ? 'Your profile has no links now.' : 'Your links are saved.' };
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') redirect('/sign-in?next=%2Fdashboard%2Fprofile');
    if (rpcErrorCode(error) === 'NOT_FOUND') redirect('/onboarding');
    state = formStateFromFailure(error, values);
    // The service names the rows it was sent; the form names the rows on the page.
    if (state.fields) {
      state.fields = Object.fromEntries(
        Object.entries(state.fields).map(([key, message]) => {
          const match = /^links\.(\d+)\.(label|url)$/.exec(key);
          const row = match ? rows[Number(match[1])]?.row : undefined;
          return [row === undefined ? key : `links.${row}.${match![2]}`, message];
        }),
      );
    }
  }
  await keepFormResult(place, state);
}

/** "Save" of the Supporter badge (profile.setSupporter; bound to IDLE by its Server Component form). ADR 0049. */
export async function saveSupporterAction(_previous: FormState, form: FormData): Promise<void> {
  const show = form.get('show') === 'on';
  const place = { form: PROFILE_SUPPORTER_FORM, page: '/dashboard/profile', anchor: `${PROFILE_SUPPORTER_FORM}-message` };
  let state: FormState;
  try {
    const result = await serverClient(await headers(), await getRequestPrincipal()).profile.setSupporter({ show });
    refresh();
    state = { status: 'done', message: result.show ? 'Your profile shows the Supporter badge.' : 'Your profile does not show the Supporter badge.' };
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') redirect('/sign-in?next=%2Fdashboard%2Fprofile');
    if (rpcErrorCode(error) === 'NOT_FOUND') redirect('/onboarding');
    state = formStateFromFailure(error, { show: show ? 'on' : '' });
  }
  await keepFormResult(place, state);
}

/** "Save" of the home page's daily draw (profile.setHomePicks; bound to IDLE by its Server Component form). ADR 0107. */
export async function saveHomePicksAction(_previous: FormState, form: FormData): Promise<void> {
  const join = form.get('join') === 'on';
  const place = { form: PROFILE_HOME_PICKS_FORM, page: '/dashboard/profile', anchor: `${PROFILE_HOME_PICKS_FORM}-message` };
  let state: FormState;
  try {
    const result = await serverClient(await headers(), await getRequestPrincipal()).profile.setHomePicks({ join });
    refresh();
    state = { status: 'done', message: result.join ? 'You are in the daily draw.' : 'You have left the daily draw. The home page does not show you.' };
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') redirect('/sign-in?next=%2Fdashboard%2Fprofile');
    if (rpcErrorCode(error) === 'NOT_FOUND') redirect('/onboarding');
    state = formStateFromFailure(error, { join: join ? 'on' : '' });
  }
  await keepFormResult(place, state);
}

const VIDEO_ROWS = 20;

/** "Save videos" (profile.setVideos; bound to IDLE by its Server Component form). ADR 0050. */
export async function saveProfileVideosAction(_previous: FormState, form: FormData): Promise<void> {
  const values: Record<string, string> = {};
  const rows: { title: string; url: string; row: number }[] = [];
  for (let i = 0; i < VIDEO_ROWS; i++) {
    const title = String(form.get(`videos.${i}.title`) ?? '').slice(0, 400);
    const url = String(form.get(`videos.${i}.url`) ?? '').slice(0, 1000);
    values[`videos.${i}.title`] = title;
    values[`videos.${i}.url`] = url;
    if (title.trim() || url.trim()) rows.push({ title, url, row: i });
  }
  const place = { form: PROFILE_VIDEOS_FORM, page: '/dashboard/profile', anchor: `${PROFILE_VIDEOS_FORM}-message` };
  let state: FormState;
  try {
    const result = await serverClient(await headers(), await getRequestPrincipal()).profile.setVideos({ videos: rows.map(({ title, url }) => ({ title, url })) });
    refresh();
    state = { status: 'done', message: result.videos.length === 0 ? 'Your profile has no videos now.' : 'Your videos are saved.' };
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') redirect('/sign-in?next=%2Fdashboard%2Fprofile');
    if (rpcErrorCode(error) === 'NOT_FOUND') redirect('/onboarding');
    state = formStateFromFailure(error, values);
    // The service names the rows it was sent; the form names the rows on the page.
    if (state.fields) {
      state.fields = Object.fromEntries(
        Object.entries(state.fields).map(([key, message]) => {
          const match = /^videos\.(\d+)\.(title|url)$/.exec(key);
          const row = match ? rows[Number(match[1])]?.row : undefined;
          return [row === undefined ? key : `videos.${row}.${match![2]}`, message];
        }),
      );
    }
  }
  await keepFormResult(place, state);
}

// --- Books and articles (ADR 0100) ----------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidOf = (form: FormData, name: string) => {
  const value = String(form.get(name) ?? '').trim();
  return UUID.test(value) ? value : '';
};

/** One books-and-articles call: a refusal goes back to its form, a success to the section's note. */
async function runWorks(formName: string, values: Record<string, string>, call: (c: ReturnType<typeof serverClient>) => Promise<string>, query = ''): Promise<void> {
  // A tie found by a catalogue search fails back to the page with that search, where its form is.
  const page = query ? `/dashboard/profile?${SEARCH_PARAM}=${encodeURIComponent(query)}` : '/dashboard/profile';
  let done: string;
  try {
    done = await call(serverClient(await headers(), await getRequestPrincipal()));
  } catch (error) {
    unstable_rethrow(error);
    if (rpcErrorCode(error) === 'UNAUTHORIZED') redirect('/sign-in?next=%2Fdashboard%2Fprofile');
    const state = formStateFromFailure(error, values);
    await keepFormResult({ form: formName, page, anchor: outcomeTarget(formName, state, false) }, state);
    return;
  }
  refresh();
  redirect(`/dashboard/profile?works-done=${done}#${PROFILE_WORKS_PREFIX}-done`);
}

/** "Add the work" (bibliography.add): a new work of the catalogue, on the account's own profile. */
export async function addProfileWorkAction(_previous: FormState, form: FormData): Promise<void> {
  const posted = postedWork(form);
  await runWorks(addFormId(PROFILE_WORKS_PREFIX), posted.values, async (c) => {
    const added = await c.bibliography.add({ personId: uuidOf(form, 'personId'), role: posted.role, work: workInput(posted.work), allowDuplicate: posted.allowDuplicate });
    // ADR 0101: the cover after the work. The work stays when its picture is refused: the page says
    // so, and "Change" under the work takes another picture.
    const cover = postedCover(form);
    if (cover.file) {
      try {
        await c.bibliography.setCover({ entryId: added.id, file: cover.file });
      } catch (error) {
        unstable_rethrow(error);
        return 'added-no-cover';
      }
    }
    return 'added';
  });
}

/** "Save" of one work (bibliography.update when its details are on the form, then bibliography.tie for the role). */
export async function saveProfileWorkAction(_previous: FormState, form: FormData): Promise<void> {
  const posted = postedWork(form);
  const entryId = uuidOf(form, 'entryId');
  await runWorks(editFormId(PROFILE_WORKS_PREFIX, entryId), posted.values, async (c) => {
    if (form.get('details') === '1') await c.bibliography.update({ entryId, work: workInput(posted.work) });
    if (form.get('details') === '1') {
      const cover = postedCover(form);
      if (cover.remove) await c.bibliography.removeCover({ entryId });
      else if (cover.file) await c.bibliography.setCover({ entryId, file: cover.file });
    }
    await c.bibliography.tie({ personId: uuidOf(form, 'personId'), entryId, role: posted.role });
    return 'saved';
  });
}

/** "Add to this profile" (bibliography.tie): a work found in the catalogue. */
export async function tieProfileWorkAction(_previous: FormState, form: FormData): Promise<void> {
  const role = String(form.get('role') ?? '').slice(0, 20);
  const entryId = uuidOf(form, 'entryId');
  await runWorks(tieFormId(PROFILE_WORKS_PREFIX, entryId), { role }, async (c) => {
    await c.bibliography.tie({ personId: uuidOf(form, 'personId'), entryId, role });
    return 'tied';
  }, String(form.get(SEARCH_PARAM) ?? '').trim().slice(0, 200));
}

/** "Remove from this profile" (bibliography.untie): the work stays in the catalogue. */
export async function untieProfileWorkAction(_previous: FormState, form: FormData): Promise<void> {
  const entryId = uuidOf(form, 'entryId');
  await runWorks(untieFormId(PROFILE_WORKS_PREFIX, entryId), {}, async (c) => {
    await c.bibliography.untie({ personId: uuidOf(form, 'personId'), entryId });
    return 'untied';
  });
}
