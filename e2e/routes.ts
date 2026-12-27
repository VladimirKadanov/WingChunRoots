/**
 * Every page of the app (plan §5.8 (d), docs/plan/RULES.md): e2e/a11y.spec.ts runs axe on each
 * one in both themes. A milestone that adds or changes a screen adds its route here.
 * Pure data, so scripts can read it too.
 */

import type { DemoAccountSlug } from '../src/fixtures/generate';

export type Theme = 'dark' | 'light';
export const THEMES: readonly Theme[] = ['dark', 'light'];

export interface AppRoute {
  /** A path that renders the page; for a dynamic route, one with demo data (`demo-` slugs). */
  path: string;
  /** Short name used in test titles and screenshot file names. */
  name: string;
  /** Expected HTTP status of the document. */
  status: number;
  /** The milestone that added or last changed the page. */
  milestone: string;
  /**
   * A key screen: compared in the visual regression (e2e/visual.spec.ts, CI) and written to
   * docs/screenshots/<milestone>/ by the screenshots project (e2e/screenshots.spec.ts).
   */
  key?: boolean;
  /**
   * A page behind sign-in (M02): the specs first sign in with e2e/helpers/auth.ts signInAs():
   * a seeded demo account or role, or `new` (a confirmed account without a profile yet).
   * M08: also a demo account by slug (src/fixtures/generate.ts), for the dashboards.
   */
  signInAs?: 'new' | 'user' | 'admin' | DemoAccountSlug;
}

export const ROUTES: readonly AppRoute[] = [
  { path: '/', name: 'home', status: 200, milestone: 'M13', key: true },
  // A deployable build answers "page not found" (ADR 0053, src/lib/styleguide.ts); the E2E build
  // serves it. E2E_DEPLOYABLE_BUILD=1: the @smoke run against the Compose container (ci.yml).
  { path: '/styleguide', name: 'styleguide', status: process.env.E2E_DEPLOYABLE_BUILD === '1' ? 404 : 200, milestone: 'M00b', key: true },
  { path: '/legal/licenses', name: 'licenses', status: 200, milestone: 'M00b' },
  // Accounts (M02).
  { path: '/sign-up', name: 'sign-up', status: 200, milestone: 'M02', key: true },
  { path: '/sign-in', name: 'sign-in', status: 200, milestone: 'M02', key: true },
  { path: '/sign-in/two-factor', name: 'two-factor', status: 200, milestone: 'M02' },
  { path: '/verify-email', name: 'verify-email', status: 200, milestone: 'M02' },
  { path: '/reset-password', name: 'reset-password', status: 200, milestone: 'M02' },
  { path: '/onboarding', name: 'onboarding', status: 200, milestone: 'M02', key: true, signInAs: 'new' },
  { path: '/account', name: 'account', status: 200, milestone: 'M02', signInAs: 'user' },
  { path: '/account/security', name: 'security', status: 200, milestone: 'M02', signInAs: 'user' },
  { path: '/admin', name: 'admin', status: 200, milestone: 'M02', signInAs: 'admin' },
  { path: '/legal/terms', name: 'terms', status: 200, milestone: 'M02' },
  { path: '/legal/privacy', name: 'privacy', status: 200, milestone: 'M02' },
  // People and their lineage (M04): a profile, its list view, and the page a hidden or missing
  // person gets (the same for both, plan §6.4).
  { path: '/people/demo-two-lineages', name: 'person', status: 200, milestone: 'M04', key: true },
  { path: '/people/demo-two-lineages/lineage', name: 'person-lineage', status: 200, milestone: 'M04', key: true },
  { path: '/people/demo-claim-only-teacher', name: 'person-not-on-record', status: 404, milestone: 'M04' },
  // The not-found page, through a path that no route will ever use.
  { path: '/demo-no-such-page', name: 'not-found', status: 404, milestone: 'M00b' },
  // Plans and dashboards (M08). The dashboards of demo accounts that no test changes: Free Sifu at
  // its limit with the upgrade prompt, and a student with a pending request. /admin/grants lists
  // grants and requests that the tests add while the visual regression runs, so its screenshots
  // come from a screen state (e2e/screenshots.spec.ts) instead.
  { path: '/plans', name: 'plans', status: 200, milestone: 'M08', key: true },
  { path: '/dashboard', name: 'dashboard-sifu', status: 200, milestone: 'M08', key: true, signInAs: 'demo-free-sifu-5' },
  { path: '/dashboard', name: 'dashboard-student', status: 200, milestone: 'M08', key: true, signInAs: 'demo-pending' },
  // Settings (usability review 2026-11): one area under /account. "Plan and billing" was
  // /dashboard/settings (a key screen since M08, for the same demo account; the old address
  // redirects); its section of e-mail settings is a page of its own, for demo-two-lineages (its
  // Plan e-mails are off; no test changes them).
  { path: '/account/plan', name: 'account-plan', status: 200, milestone: 'usability-2026-11', key: true, signInAs: 'demo-free-sifu-5' },
  { path: '/account/notifications', name: 'account-notifications', status: 200, milestone: 'usability-2026-11', signInAs: 'demo-two-lineages' },
  { path: '/admin/grants', name: 'admin-grants', status: 200, milestone: 'M08', signInAs: 'admin' },
  { path: '/admin/accounts', name: 'admin-accounts', status: 200, milestone: 'review-2026-11', signInAs: 'admin' },
  // M26: the archive editor (an archivist or an administrator).
  { path: '/admin/archive', name: 'archive-editor', status: 200, milestone: 'M26', signInAs: 'admin' },
  { path: '/admin/archive/lineages/demo-lineage-c', name: 'archive-lineage', status: 200, milestone: 'M26', signInAs: 'demo-archivist' },
  { path: '/admin/archive/people', name: 'archive-people', status: 200, milestone: 'M26', signInAs: 'admin' },
  // Review 2026-11-13 (ADR 0088): the requests naming a record without an account.
  { path: '/admin/archive/naming', name: 'archive-naming', status: 200, milestone: 'M26', signInAs: 'admin' },
  // ADR 0104: a work entered in the Library itself (a work's and a photo's own pages have fresh ids: e2e/m26-archive-editor.spec.ts runs axe on them).
  { path: '/admin/archive/works', name: 'archive-works', status: 200, milestone: 'M26', signInAs: 'admin' },
  { path: '/admin/archive/works/new', name: 'archive-work-new', status: 200, milestone: 'M26', signInAs: 'admin' },
  { path: '/admin/archive/lineages/demo-lineage-c/links', name: 'archive-links', status: 200, milestone: 'M26', signInAs: 'demo-archivist' },
  // The explorer (M05): its starting page. The three graph views and the list view need a demo
  // person's id, so they are screen states (e2e/screenshots.spec.ts, e2e/visual.spec.ts; axe in
  // e2e/m05-explorer.spec.ts).
  { path: '/explore', name: 'explore-start', status: 200, milestone: 'M05', key: true },
  // Names, profile and privacy (M07): the profile editor and the privacy page of a demo account
  // that no test changes (the tests that save use accounts of their own). The search palette is a
  // screen state (e2e/screenshots.spec.ts, e2e/visual.spec.ts, e2e/m07-search.spec.ts).
  { path: '/dashboard/profile', name: 'profile', status: 200, milestone: 'M07', key: true, signInAs: 'demo-pending' },
  // "My city is missing" (role replay 2026-11-25, P2-12): it sends nothing until submitted.
  { path: '/dashboard/places/missing?next=/dashboard/profile', name: 'places-missing', status: 200, milestone: 'replay-2026-11', signInAs: 'demo-pending' },
  { path: '/dashboard/lineages/missing', name: 'lineages-missing', status: 200, milestone: 'journey-2026-11', signInAs: 'demo-pending' },
  { path: '/account/privacy', name: 'account-privacy', status: 200, milestone: 'M07', key: true, signInAs: 'demo-pending' },
  // Teacher requests (M09): demo accounts that no test changes. demo-pending has one request
  // waiting; demo-free-sifu-5 has five students, one request at its limit and the upgrade prompt
  // (its approval is refused, so nothing changes). The tests that approve use accounts of their own.
  { path: '/dashboard/teachers', name: 'teachers', status: 200, milestone: 'M09', key: true, signInAs: 'demo-pending' },
  { path: '/dashboard/teachers/new', name: 'teachers-new', status: 200, milestone: 'M09', key: true, signInAs: 'demo-pending' },
  { path: '/dashboard/students/requests', name: 'student-requests', status: 200, milestone: 'M09', key: true, signInAs: 'demo-free-sifu-5' },
  // A Sifu's invite link and the page it opens (role replay 2026-11-25, ADR 0058): read only.
  { path: '/dashboard/students/invite', name: 'students-invite', status: 200, milestone: 'M09', signInAs: 'demo-pro-sifu-8' },
  { path: '/join/demo-pro-sifu-8', name: 'join', status: 200, milestone: 'M09' },
  // Evidence and the review queue (M10a). The claim form of a demo account that no test changes;
  // the queue as the seeded administrator sees it (the seeded cases: the M10a spec, which adds and
  // decides cases, runs in the exclusive run after the visual regression); the archival edit of
  // demo-root-c as the seeded archivist. The case card needs a case's id: a screen state
  // (e2e/screenshots.spec.ts).
  { path: '/dashboard/teachers/historical', name: 'teachers-historical', status: 200, milestone: 'M10a', key: true, signInAs: 'demo-pending' },
  { path: '/admin/review', name: 'review-queue', status: 200, milestone: 'M10a', key: true, signInAs: 'admin' },
  { path: '/admin/review/records/demo-root-c', name: 'review-record', status: 200, milestone: 'M10a', key: true, signInAs: 'demo-archivist' },
  // Invitations, claims, instructors, reports and arbitration (M10b): demo accounts that no test
  // changes (the tests that invite, claim, report and arbitrate use accounts of their own). The
  // invitation page needs a token, the case page a case's id and the arbitration form a
  // relationship's id: screen states (e2e/screenshots.spec.ts), with axe in both themes in
  // e2e/m10b-claims.spec.ts on ids its tests make (the invitation page, the case page of a claim
  // and of a dispute, the arbitration form with its error).
  { path: '/dashboard/teachers/invite', name: 'teachers-invite', status: 200, milestone: 'M10b', key: true, signInAs: 'demo-pending' },
  { path: '/dashboard/instructor', name: 'instructor', status: 200, milestone: 'M10b', key: true, signInAs: 'demo-free-sifu-5' },
  { path: '/dashboard/cases', name: 'cases', status: 200, milestone: 'M10b', signInAs: 'demo-pending' },
  { path: '/people/demo-two-lineages/report', name: 'report', status: 200, milestone: 'M10b', key: true, signInAs: 'demo-pending' },
  // Schools and the map (M11). The finder's list view, a school with an exact location and a
  // city-only one, the page of a school that is not public (a draft: the same page as a missing
  // address, with noindex), and the school pages of the dashboard of a demo Sifu that no test
  // changes (demo-free-sifu-5 lists no school; the tests that list use accounts of their own, in
  // the exclusive run). The map view needs its map to settle: screen states
  // (e2e/helpers/schools.ts SCHOOL_MAP_SCREENS), with axe in e2e/m11-schools.spec.ts.
  { path: '/schools?view=list', name: 'schools-list', status: 200, milestone: 'M11', key: true },
  // The empty answer: no demo school is within 10 km of Varna (nor are the tests' Leipzig schools).
  { path: '/schools?view=list&near=Varna&radius=10', name: 'schools-empty', status: 200, milestone: 'M11', key: true },
  { path: '/schools/demo-school-sofia', name: 'school', status: 200, milestone: 'M11', key: true },
  { path: '/schools/demo-school-city-only', name: 'school-city-only', status: 200, milestone: 'M11', key: true },
  { path: '/schools/demo-school-hamburg-draft', name: 'school-not-listed', status: 200, milestone: 'M11', key: true },
  { path: '/dashboard/schools', name: 'dashboard-schools', status: 200, milestone: 'M11', key: true, signInAs: 'demo-free-sifu-5' },
  { path: '/dashboard/schools/new', name: 'dashboard-school-new', status: 200, milestone: 'M11', key: true, signInAs: 'demo-free-sifu-5' },
  // The system status (M12) as the seeded administrator sees it. Its counts move while the tests
  // run, so it is not in the visual regression; its screenshots come from a screen state
  // (e2e/screenshots.spec.ts) with the fictional archives of e2e/helpers/ops.ts.
  { path: '/admin/system', name: 'admin-system', status: 200, milestone: 'M12', signInAs: 'admin' },
  // M15: organizations. The public list and a seeded demo organization's page (demo-federation-north
  // lists two seeded public members); the account's organizations and the application form as an
  // account that administers none (demo-root-a: the tests that apply use accounts of their own, in
  // the exclusive run); and the administrators' list. Not key screens yet: their baselines come
  // from a CI run (docs/plan/M15-organizations.md).
  { path: '/organizations', name: 'organizations', status: 200, milestone: 'M15' },
  // ADR 0100: the public library of books and articles (empty in the demo data).
  { path: '/library', name: 'library', status: 200, milestone: 'bibliography-2026-12' },
  { path: '/organizations/demo-federation-north', name: 'organization', status: 200, milestone: 'M15' },
  { path: '/organizations/demo-not-an-organization', name: 'organization-not-listed', status: 200, milestone: 'M15' },
  { path: '/dashboard/organization', name: 'dashboard-organization', status: 200, milestone: 'M15', signInAs: 'user' },
  // ADR 0074: an organization's claim link; an unknown token reads "Claim link not found".
  { path: `/claim/${'A'.repeat(43)}`, name: 'claim-link-missing', status: 200, milestone: 'M24' },
  { path: '/dashboard/organization/apply', name: 'dashboard-organization-apply', status: 200, milestone: 'M15', signInAs: 'user' },
  { path: '/admin/organizations', name: 'admin-organizations', status: 200, milestone: 'M15', signInAs: 'admin' },
  // M16: galleries. The own gallery's page as demo-two-lineages (its seeded profile photo, at its
  // Free Student allowance of 1, with the upgrade prompt; no test changes it), the same page as an
  // account without a profile yet, and the profile and the school pages above with their seeded
  // photos (demo-two-lineages, demo-school-sofia; the gallery of several is demo-pro-sifu-8's). The school's
  // "Logo and photos" page needs a school of the account's own: e2e/m16-galleries.spec.ts runs
  // axe on it in both themes. Not key screens yet: their baselines come from a CI run
  // (docs/plan/M16-galleries.md).
  { path: '/dashboard/photos', name: 'dashboard-photos', status: 200, milestone: 'M16', signInAs: 'demo-two-lineages' },
  { path: '/dashboard/photos', name: 'dashboard-photos-no-profile', status: 200, milestone: 'M16', signInAs: 'new' },
  // M17: the event calendar. The list (upcoming, past, filtered, a filter with no result), the
  // pages of the seeded events (one with a poster, an online one, a cancelled one) and the page of
  // an event that is not listed (the same for a removed one: status 200 and noindex, as a school
  // that is not listed, ADR 0014; the API and the .ics answer 404). The dashboard of demo-pro-sifu-8 with
  // its three events of March 2027 (the month's allowance used; no test changes them), of a Free Sifu
  // with the upgrade prompt and of a Student; the new event's form. The pages of one own event need
  // an event of the account's own: e2e/m17-events.spec.ts runs axe on them in both themes. Not key
  // screens yet, as in M14–M16: a key screen needs its final screenshot in docs/screenshots/M13
  // (scripts/verify.d/M13.sh) and its baselines come from a CI run; /events and the event page are
  // the first to make key (docs/plan/M17-events.md).
  { path: '/events', name: 'events', status: 200, milestone: 'M17' },
  { path: '/events?when=past', name: 'events-past', status: 200, milestone: 'M17' },
  { path: '/events?country=GB&kind=camp', name: 'events-filtered', status: 200, milestone: 'M17' },
  { path: '/events?country=ZZ', name: 'events-empty', status: 200, milestone: 'M17' },
  { path: '/events/demo-seminar-chum-kiu-sofia', name: 'event', status: 200, milestone: 'M17' },
  { path: '/events/demo-online-theory-evening', name: 'event-online', status: 200, milestone: 'M17' },
  { path: '/events/demo-cancelled-exam-session', name: 'event-cancelled', status: 200, milestone: 'M17' },
  { path: '/events/demo-no-such-event', name: 'event-not-listed', status: 200, milestone: 'M17' },
  { path: '/dashboard/events', name: 'dashboard-events', status: 200, milestone: 'M17', signInAs: 'demo-pro-sifu-8' },
  { path: '/dashboard/events', name: 'dashboard-events-free-sifu', status: 200, milestone: 'M17', signInAs: 'demo-free-sifu-5' },
  { path: '/dashboard/events', name: 'dashboard-events-student', status: 200, milestone: 'M17', signInAs: 'demo-pending' },
  { path: '/dashboard/events/new', name: 'dashboard-event-new', status: 200, milestone: 'M17', signInAs: 'demo-pro-sifu-8' },
  // Notices (M18): every notice of demo-two-lineages, an account no test signs in as (its expired
  // grant, the limit notice, the removed photo; the Plan e-mail off), a category, and the empty
  // state of another; the unsubscribe page of a link that is not one (the page of a good link needs
  // a token: e2e/m18-notices.spec.ts runs axe on it in both themes).
  { path: '/dashboard/notifications', name: 'dashboard-notifications', status: 200, milestone: 'M18', key: true, signInAs: 'demo-two-lineages' },
  { path: '/dashboard/notifications?category=plan', name: 'dashboard-notifications-plan', status: 200, milestone: 'M18', signInAs: 'demo-two-lineages' },
  { path: '/dashboard/notifications?category=organizations', name: 'dashboard-notifications-empty', status: 200, milestone: 'M18', signInAs: 'demo-two-lineages' },
  { path: '/unsubscribe', name: 'unsubscribe-stale', status: 200, milestone: 'M18' },
  // The training passport (M19): the profile of the seeded Premium Student (demo-b-166's
  // person, demo-b-166 with seed 20261016) with the full timeline, and demo-two-lineages above with
  // the basic one (M04's key screen); the own passport of the Premium Student, of the Free Student
  // (entries kept but hidden by the plan, the upgrade prompt) and of an account without a profile;
  // the teacher's list of students (demo-pro-sifu-8) and of a student account without any. No test
  // changes these accounts' passports (e2e/m19-passport.spec.ts uses accounts of its own). The
  // teacher's entry forms need a student's id: a screen state (e2e/screenshots.spec.ts), and the
  // spec runs axe on them in both themes. Key screens: their baselines come from a CI run.
  { path: '/people/demo-b-166', name: 'person-passport', status: 200, milestone: 'M19', key: true },
  { path: '/dashboard/passport', name: 'dashboard-passport', status: 200, milestone: 'M19', key: true, signInAs: 'demo-premium-student' },
  { path: '/dashboard/passport', name: 'dashboard-passport-basic', status: 200, milestone: 'M19', signInAs: 'demo-two-lineages' },
  { path: '/dashboard/passport', name: 'dashboard-passport-no-profile', status: 200, milestone: 'M19', signInAs: 'new' },
  // ADR 0046: the print view of the passport (full and basic), and the organizer's attendance requests.
  { path: '/dashboard/passport/print', name: 'dashboard-passport-print', status: 200, milestone: 'M19', signInAs: 'demo-premium-student' },
  { path: '/dashboard/passport/print', name: 'dashboard-passport-print-basic', status: 200, milestone: 'M19', signInAs: 'demo-two-lineages' },
  { path: '/dashboard/events/attendance', name: 'dashboard-events-attendance', status: 200, milestone: 'M17', signInAs: 'demo-pro-sifu-8' },
  // ADR 0048: the kung fu family, on the plan and without it.
  { path: '/dashboard/family', name: 'dashboard-family', status: 200, milestone: 'M19', signInAs: 'demo-premium-student' },
  { path: '/dashboard/family', name: 'dashboard-family-basic', status: 200, milestone: 'M19', signInAs: 'demo-two-lineages' },
  { path: '/dashboard/students', name: 'dashboard-students', status: 200, milestone: 'M19', key: true, signInAs: 'demo-pro-sifu-8' },
  { path: '/dashboard/students', name: 'dashboard-students-none', status: 200, milestone: 'M19', signInAs: 'demo-pending' },
  // A grading for several students and the rank ladder (role replay 2026-11-25, P2-8, ADR 0072): read only.
  { path: '/dashboard/students/grading', name: 'students-grading', status: 200, milestone: 'M19', signInAs: 'demo-pro-sifu-8' },
  { path: '/dashboard/students/ladder', name: 'students-ladder', status: 200, milestone: 'M19', signInAs: 'demo-pro-sifu-8' },
  // The activity check of the listed schools (M20; DEFAULT D17): the owner's list of demo-pro-sifu-8
  // with its two demo schools in the check (demo-school-awaiting-birmingham awaiting confirmation,
  // demo-school-hidden-munich hidden from the map; fixed dates, no test changes them), and the
  // staff page with every listed school and a filter by stage. The owner's page of each school
  // needs its id: screen states (e2e/screenshots.spec.ts), and e2e/m20-school-activity.spec.ts runs
  // axe on the page of a hidden school in both themes. Key screens: their baselines come from a CI run.
  { path: '/dashboard/schools', name: 'dashboard-schools-activity', status: 200, milestone: 'M20', key: true, signInAs: 'demo-pro-sifu-8' },
  { path: '/admin/schools', name: 'admin-schools', status: 200, milestone: 'M20', key: true, signInAs: 'admin' },
  { path: '/admin/schools?stage=hidden', name: 'admin-schools-hidden', status: 200, milestone: 'M20', signInAs: 'admin' },
  // Trial lessons, the schedule and fees, and the school stats (M21, docs/adr/0024-trial-lessons.md):
  // the trial lesson form of demo-school-sofia as demo-pending (nothing sent: the tests that send use
  // accounts of their own, in the exclusive run), the same page for demo-root-a, whose request there
  // is open, and the sender's list of demo-premium-student (its answered request), of demo-root-a
  // (its open one) and of an account without any. demo-school-sofia's own page above shows its
  // schedule and fees. The owner's inbox, schedule and statistics need the school's id: screen
  // states (e2e/screenshots.spec.ts), and e2e/m21-trial-lessons-view.spec.ts runs axe on them in
  // both themes. Key screens: their baselines come from a CI run.
  { path: '/schools/demo-school-sofia/trial', name: 'school-trial', status: 200, milestone: 'M21', key: true, signInAs: 'demo-pending' },
  { path: '/schools/demo-school-sofia/trial', name: 'school-trial-open', status: 200, milestone: 'M21', signInAs: 'user' },
  { path: '/dashboard/trial-lessons', name: 'dashboard-trial-lessons', status: 200, milestone: 'M21', key: true, signInAs: 'demo-premium-student' },
  { path: '/dashboard/trial-lessons', name: 'dashboard-trial-lessons-empty', status: 200, milestone: 'M21', signInAs: 'demo-pending' },
  // Review 2026-11-13 (ADR 0088): the requests to name the account.
  { path: '/dashboard/naming', name: 'dashboard-naming', status: 200, milestone: 'M15', signInAs: 'user' },
  // Payments in test mode (M22, docs/adr/0025-billing.md): the billing page of demo-premium-student
  // (its active Premium Student subscription and its payment), of demo-free-sifu-5 (its ended
  // Professional Sifu subscription, kept, and the offer of the plan again) and of an account without
  // any; the administrator's list of subscriptions (not a key screen: the exclusive run adds rows).
  // The demo dates follow the day of the seed (src/fixtures/billing.ts), so the visual regression
  // hides them ([data-visual-date], e2e/visual.css). The test checkout and the page of one
  // subscription need an id: screen states (e2e/screenshots.spec.ts), and the M22 specs run axe on
  // them in both themes. Key screens: their baselines come from a CI run.
  // Role replay 2026-11-25 (P2-13): billing is part of /account/plan; the ended subscription of
  // demo-free-sifu-5 is the account-plan route above.
  { path: '/account/plan', name: 'account-plan-subscribed', status: 200, milestone: 'M22', key: true, signInAs: 'demo-premium-student' },
  { path: '/account/plan?plan=premium_student', name: 'account-plan-offer', status: 200, milestone: 'M22', signInAs: 'demo-pending' },
  { path: '/admin/billing', name: 'admin-billing', status: 200, milestone: 'M22', signInAs: 'admin' },
  // ADR 0041: the control panel's reports (growth by default; the billing report for admins).
  { path: '/admin/reports', name: 'admin-reports', status: 200, milestone: 'review-2026-11', signInAs: 'admin' },
  { path: '/admin/reports?report=billing', name: 'admin-reports-billing', status: 200, milestone: 'review-2026-11', signInAs: 'admin' },
  // Governance (M25, docs/adr/0028-governance.md): the digital successor page of demo-pro-sifu-8
  // (Professional Sifu, the nomination form with its verified student demo-premium-student) and of
  // demo-free-sifu-5 (the plan's limit, said once); "Report a lineage error" of a public profile with
  // one public relationship as demo-pending; the change history of a shared archival record (an
  // unclaimed demo record), with "Propose a correction" for a signed-in account. No test writes
  // to these demo accounts or records (the M25 spec that does uses accounts and records of its own,
  // in the exclusive run). The party case page with an appeal needs a case's id: e2e/m25-governance.spec.ts
  // runs axe on it in both themes. Key screen: its baselines come from a CI run.
  { path: '/dashboard/succession', name: 'dashboard-succession', status: 200, milestone: 'M25', key: true, signInAs: 'demo-pro-sifu-8' },
  { path: '/dashboard/succession', name: 'dashboard-succession-limit', status: 200, milestone: 'M25', signInAs: 'demo-free-sifu-5' },
  { path: '/people/demo-a-005/dispute', name: 'lineage-dispute', status: 200, milestone: 'M25', signInAs: 'demo-pending' },
  { path: '/people/demo-a-005/record', name: 'record-history', status: 200, milestone: 'M25' },
  { path: '/people/demo-a-005/record', name: 'record-propose', status: 200, milestone: 'M25', signInAs: 'demo-pending' },
  // ADR 0040: "Ask to claim this profile" of an unclaimed demo record, as an account without a
  // profile (the form) and as one with a profile (the refusal). No test claims demo-a-005 (the
  // claim spec makes records of its own, in the exclusive run).
  { path: '/people/demo-a-005/claim', name: 'claim-profile', status: 200, milestone: 'usability-2026-11', signInAs: 'new' },
  { path: '/people/demo-a-005/claim', name: 'claim-profile-refused', status: 200, milestone: 'usability-2026-11', signInAs: 'demo-pending' },
  // ADR 0045: the lineage card of the seeded Premium Student (public, a student of demo-pro-sifu-8),
  // and "Not on the record" for a person whose plan has no card (inline: the page streams).
  { path: '/people/demo-b-166/card', name: 'lineage-card', status: 200, milestone: 'premium-2026-11', key: true },
  { path: '/people/demo-two-lineages/card', name: 'lineage-card-none', status: 200, milestone: 'premium-2026-11' },
  // ADR 0052: the Month view of the calendar (March 2027 with its seeded events; a chosen day), the
  // organizer filter from an organization's page, and an online event's page with its drawn banner.
  { path: '/events?view=month&month=2027-03', name: 'events-month', status: 200, milestone: 'redesign-2026-11' },
  { path: '/events?view=month&month=2027-03&day=2027-03-13', name: 'events-month-day', status: 200, milestone: 'redesign-2026-11' },
  { path: '/events?organization=demo-federation-north', name: 'events-organization', status: 200, milestone: 'redesign-2026-11' },
];

/** The two viewports of the visual regression and the screenshots (plan §5.8 (d)). */
export interface ScreenSize {
  name: '390x844' | '1440x900';
  width: number;
  height: number;
  mobile: boolean;
}
export const SCREEN_SIZES: readonly ScreenSize[] = [
  { name: '390x844', width: 390, height: 844, mobile: true },
  { name: '1440x900', width: 1440, height: 900, mobile: false },
];

export const KEY_ROUTES: readonly AppRoute[] = ROUTES.filter((route) => route.key);

/**
 * Every route, grouped by account, for a test that opens them all in one page: each return to a staff
 * account waits for a fresh TOTP code (up to 30 s), and in the order above those waits outgrew the
 * timeouts of mobile-webkit in CI.
 */
export const ROUTES_BY_ACCOUNT: readonly AppRoute[] = [...ROUTES].sort((a, b) => (a.signInAs ?? '').localeCompare(b.signInAs ?? ''));
