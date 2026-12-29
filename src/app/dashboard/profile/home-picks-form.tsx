// "Sifu and student of the day" of /dashboard/profile (owner decision 2026-12-29,
// docs/adr/0107-home-daily-picks.md): whether the member may be picked for the home page, on until
// they switch it off, on every plan. A Server Component posting to a thin Server Action over
// profile.setHomePicks; the outcome comes back through the page (keepFormResult).

import { buttonVariants } from '@/components/ui/button-variants';
import { type FormState, IDLE, messageId } from '@/lib/form-state';
import { saveHomePicksAction } from './actions';
import { PROFILE_HOME_PICKS_FORM } from './form-ids';

export function HomePicksForm({ join, ready, initial }: { join: boolean; ready: boolean; initial: FormState | null }) {
  const form = PROFILE_HOME_PICKS_FORM;
  const state = initial ?? IDLE;
  const chosen = state.status === 'error' ? state.values?.join === 'on' : join;
  return (
    <section aria-labelledby={`${form}-heading`} className="grid gap-3" data-testid="profile-home-picks">
      <h2 id={`${form}-heading`} className="font-display text-section">
        Sifu and student of the day
      </h2>
      <p className="max-w-[60ch] text-ui text-fg-muted">
        Every day the home page features one Sifu and one student, drawn among the public profiles with a photo and a verified link. It shows
        only what your public profile shows.
        {join && !ready ? ' Your profile cannot be drawn yet: it needs to be public, with a photo and at least one verified link.' : ''}
      </p>
      <form id={form} action={saveHomePicksAction.bind(null, IDLE)} className="grid gap-3" data-testid="profile-home-picks-form">
        <label className="flex min-h-11 items-center gap-3 text-ui">
          <input type="checkbox" name="join" defaultChecked={chosen} className="size-5 accent-fg" data-testid="profile-home-picks-join" />
          I can be picked for the home page
        </label>
        <div>
          <button type="submit" className={buttonVariants({ variant: 'secondary' })} data-testid="profile-home-picks-save">
            Save
          </button>
        </div>
        <div id={`${form}-message`} tabIndex={-1}>
          {state.status === 'error' ? (
            <p id={messageId(form)} role="alert" className="text-ui text-danger" data-testid="profile-home-picks-error">
              <span className="font-semibold">Not saved:</span> {state.message}
            </p>
          ) : state.status === 'done' ? (
            <p role="status" className="text-ui font-semibold" data-testid="profile-home-picks-notice">
              {state.message}
            </p>
          ) : null}
        </div>
      </form>
    </section>
  );
}
