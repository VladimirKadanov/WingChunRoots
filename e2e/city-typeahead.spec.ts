/**
 * Role replay 2026-11-25, P2-12: the city field is a type-ahead over every place of the GeoNames
 * extract (a town of about 9,000 people, not in the old list of large cities), and "My city is
 * missing" tells the admins a place's name and country. Fictional demo data only (D20).
 */
import { expect, test, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';

import { getDb } from '../src/server/db';
import { closeHelpers, createConfirmedAccount, loadTestEnv, signInAsForPages } from './helpers/auth';
import { freshAccount } from './helpers/plans';
import { chooseCity, expectNoAxeViolations } from './helpers/ui';

test.beforeAll(() => {
  loadTestEnv();
});
test.afterAll(closeHelpers);

test('@nav the profile finds a small town by any spelling and saves it (P2-12)', async ({ page }) => {
  const account = await freshAccount(page, { name: 'Demo Townsfolk Ilex' });
  await page.goto('/dashboard/profile');
  await expect(page.getByRole('button', { name: 'Add a name' })).toBeVisible();

  // The Cyrillic spelling finds it as well; the keyboard moves through the options.
  const box = page.getByRole('combobox', { name: 'City or town' }).and(page.locator('input'));
  await box.fill('Банско');
  const option = page.getByRole('option', { name: 'Bansko, BG' });
  await expect(option).toBeVisible();
  await expect(box).toHaveAttribute('aria-expanded', 'true');
  await box.press('ArrowDown');
  await expect(box).toHaveAttribute('aria-activedescendant', (await option.getAttribute('id'))!);
  await box.press('Escape');
  await expect(box).toHaveAttribute('aria-expanded', 'false');

  await chooseCity(page, 'Bansk', 'Bansko, BG');
  // Choosing the town sets its country.
  await expect(page.getByLabel(/^Country/)).toHaveValue('BG');
  await expectNoAxeViolations(page, '/dashboard/profile (city type-ahead)');
  await page.getByRole('button', { name: 'Save my profile' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Your profile is saved.' })).toBeVisible();

  const rows = await getDb().execute<{ place: string | null }>(sql`
    SELECT pl.name AS place FROM person p JOIN auth_user u ON u.id = p.claimed_by_user_id LEFT JOIN place pl ON pl.id = p.place_id WHERE u.email = ${account.email}`);
  expect(rows.rows).toEqual([{ place: 'Bansko' }]);

  // The saved town is shown again after a reload.
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'City or town' }).and(page.locator('input'))).toHaveValue('Bansko, BG');
});

test('@nav "My city is missing" tells the admins and leads back to the form (P2-12)', async ({ page }) => {
  await freshAccount(page, { name: 'Demo Townsfolk Juniper' });
  await page.goto('/dashboard/profile');
  await expect(page.getByRole('button', { name: 'Add a name' })).toBeVisible();
  await page.getByTestId('missing-city-link').first().click();
  await expect(page).toHaveURL(/\/dashboard\/places\/missing\?next=%2Fdashboard%2Fprofile/);
  await expect(page.getByRole('heading', { level: 1, name: 'My city is missing' })).toBeVisible();

  const form = page.getByTestId('missing-place-form');
  // Nothing typed: the form says what is missing.
  await page.getByRole('button', { name: 'Tell the administrators' }).click();
  await expect(page.getByText('Type the name of your city or town.').first()).toBeVisible();

  const name = `Demo Hamlet ${Date.now().toString(36)}`;
  await form.getByLabel('City or town').fill(name);
  await form.getByLabel('Country').selectOption('BG');
  await page.getByRole('button', { name: 'Tell the administrators' }).click();
  await expect(page.getByText(`The administrators now know that ${name} is missing`)).toBeVisible();

  const told = await getDb().execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM notification n JOIN auth_user u ON u.id = n.user_id
     WHERE u.role = 'admin' AND n.template = 'place.missing' AND n.payload->>'name' = ${name}`);
  expect(told.rows[0]!.n).toBeGreaterThan(0);

  await page.getByTestId('missing-place-back').click();
  await expect(page).toHaveURL(/\/dashboard\/profile$/);
});

/**
 * Opens a form with the type-ahead's module held, so the select of the large cities still stands
 * there on the hydrated page; `release` lets the type-ahead take its place.
 */
async function openWithSelect(page: Page, path: string) {
  let release!: () => void;
  const typeAheadHeld = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = 0;
  await page.route('**/_next/static/**/*.js', async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    // The name of the list of options, which only the type-ahead's module holds.
    if (body.includes('Cities and towns')) {
      held++;
      await typeAheadHeld;
    }
    await route.fulfill({ response, body });
  });
  await page.goto(path);
  await expect.poll(() => held, 'the module of the type-ahead was held').toBeGreaterThan(0);
  const select = page.locator('select[name="placeId"]').filter({ visible: true });
  await expect(select).toBeVisible();
  // Hydrated: React has given the select its event handlers.
  await expect.poll(() => select.evaluate((el) => Object.keys(el).some((key) => key.startsWith('__reactProps$')))).toBe(true);
  // As in Safari, nothing moves the page back when its content moves.
  await page.evaluate(() => {
    document.documentElement.style.overflowAnchor = 'none';
    document.body.style.overflowAnchor = 'none';
  });
  return release;
}

/** From the top of the city field to the button that sends its form, in CSS px. */
const cityToSubmit = (page: Page) =>
  page.evaluate(() => {
    const city = [...document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[name="placeId"]')].find((el) => el.closest('[data-field]')?.checkVisibility())!;
    const field = city.closest('[data-field]')!;
    const submit = [...city.form!.querySelectorAll('button[type="submit"]')].at(-1)!;
    return Math.round(submit.getBoundingClientRect().top - field.getBoundingClientRect().top);
  });

const typeAhead = (page: Page) => page.locator('[data-city-field]').filter({ visible: true });

const FORMS = [
  { path: '/dashboard/profile', signIn: (page: Page) => freshAccount(page, { name: 'Demo Townsfolk Linden' }) },
  { path: '/onboarding', signIn: (page: Page) => createConfirmedAccount(page) },
  { path: '/dashboard/schools/new', signIn: (page: Page) => signInAsForPages(page, 'demo-free-sifu-5') },
  { path: '/dashboard/events/new', signIn: (page: Page) => signInAsForPages(page, 'demo-pro-sifu-8') },
];

for (const { path, signIn } of FORMS) {
  test(`@nav nothing below the city field of ${path} moves when the type-ahead takes the place of the select`, async ({ page }) => {
    await signIn(page);
    const release = await openWithSelect(page, path);
    const before = await cityToSubmit(page);
    release();
    await expect(typeAhead(page)).toBeVisible();
    expect(await cityToSubmit(page)).toBe(before);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
}

for (const { path, signIn } of FORMS) {
  test(`@nav the button of ${path} stays where the server drew it when the page's JavaScript runs`, async ({ page }) => {
    await signIn(page);
    let release!: () => void;
    const scriptsHeld = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/_next/static/**/*.js', async (route) => {
      await scriptsHeld;
      await route.continue();
    });
    await page.goto(path, { waitUntil: 'commit' });
    await expect(page.locator('select[name="placeId"]').filter({ visible: true })).toBeVisible();
    // The page's own fonts, so that only the JavaScript changes between the two readings. Not
    // document.fonts.ready: WebKit keeps it pending until the page has loaded, which the held scripts prevent.
    await page.evaluate(async () => {
      await Promise.all([...document.fonts].map((font) => font.load()));
    });
    const submitInForm = () =>
      page.evaluate(() => {
        const city = [...document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[name="placeId"]')].find((el) => el.closest('[data-field]')?.checkVisibility())!;
        const submit = [...city.form!.querySelectorAll('button[type="submit"]')].at(-1)!;
        return Math.round(submit.getBoundingClientRect().top - city.form!.getBoundingClientRect().top);
      });
    const before = await submitInForm();
    release();
    await expect(typeAhead(page)).toBeVisible();
    expect(await submitInForm()).toBe(before);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
}

test('@nav a press on Save that the type-ahead arrives in the middle of still saves the profile', async ({ page }) => {
  // The iPhone runs of m07-search.spec.ts (2026-12-28 and 29): the button moved from under the
  // finger between the press and its release, so there was no click and nothing was sent.
  await freshAccount(page, { name: 'Demo Townsfolk Maple' });
  const release = await openWithSelect(page, '/dashboard/profile');
  const save = page.getByRole('button', { name: 'Save my profile' });
  await save.scrollIntoViewIfNeeded();
  const box = (await save.boundingBox())!;
  // Near the top edge, where a move of a few px is enough to lose the button.
  await page.mouse.move(box.x + box.width / 2, box.y + 6);
  await page.mouse.down();
  release();
  await expect(typeAhead(page)).toBeVisible();
  await page.mouse.up();
  await expect(page.getByRole('status').filter({ hasText: 'Your profile is saved.' })).toBeVisible();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});
