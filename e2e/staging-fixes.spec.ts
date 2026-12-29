/**
 * The points of the staging test of 2026-12-29 (ADR 0109), walked as a new member and a visitor, on a
 * computer and on a phone (with taps): what a refused name is told, where onboarding ends, the way from
 * a search that finds no teacher to the invitation, the settings menu, the plan page's order, and the
 * letters typed before the search is ready. Fictional demo data (D20).
 */
import { expect, type Locator, test, type TestInfo } from '@playwright/test';

import { closeHelpers, loadTestEnv, signInAs } from './helpers/auth';
import { nodeOf, openExplorer, personIdOf } from './helpers/explorer';
import { freshAccount } from './helpers/plans';

test.beforeAll(loadTestEnv);
test.afterAll(closeHelpers);

const seen = (locator: Locator) => locator.filter({ visible: true }).first();
/** A tap on a phone, a click on a computer. */
const press = (info: TestInfo, locator: Locator) => (info.project.use.hasTouch ? seen(locator).tap() : seen(locator).click());
const shot = async (page: import('@playwright/test').Page, info: TestInfo, name: string, full = false) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${info.project.name}-${name}.png`, fullPage: full });
};

test('@M02 a new member is told about signs in the name, lands at the top of the dashboard and adds a teacher the search does not find', async ({ page }, info) => {
  test.setTimeout(90_000);
  await signInAs(page, 'new');
  await page.goto('/onboarding');
  const name = seen(page.getByLabel(/^Name in Latin letters/));
  await name.fill('Demo Pupil (test 2)');
  const save = page.getByRole('button', { name: 'Save my profile' });
  await press(info, save);
  await expect(seen(page.getByText(/^Leave out brackets, numbers and other signs/))).toBeVisible();
  await shot(page, info, 'onboarding-refused');
  await name.fill('Demo Pupil');
  await seen(save).scrollIntoViewIfNeeded();
  await press(info, save);
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(seen(page.getByTestId('next-steps'))).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY), 'the dashboard opens at its top').toBe(0);
  await shot(page, info, 'dashboard-new');

  // Not found in the search: the typed name goes along to the invitation, never in the address.
  await page.goto('/dashboard/teachers/new');
  await press(info, page.getByRole('button', { name: 'Find your teacher' }));
  const palette = page.getByTestId('search-palette');
  await palette.getByRole('combobox').fill('Demo Qwx Nobodyhere');
  const add = palette.getByTestId('palette-add-person');
  await expect(add).toHaveText('Add “Demo Qwx Nobodyhere”');
  await shot(page, info, 'palette-add');
  await press(info, add);
  await expect(page).toHaveURL(/\/dashboard\/teachers\/invite\?from=search$/);
  await expect(seen(page.getByRole('heading', { name: 'Is your teacher still living?' }))).toBeVisible();
  await shot(page, info, 'invite-question');
  await press(info, page.getByRole('link', { name: 'Yes, add and invite them' }));
  const form = seen(page.getByTestId('invite-form'));
  await expect(form.getByLabel(/^Teacher.s name in Latin letters/)).toHaveValue('Demo Qwx Nobodyhere');
  await expect(form.getByLabel('I still train with this teacher')).toBeChecked();
  await expect(seen(page.getByTestId('lineage-missing-link'))).toBeVisible();
  await shot(page, info, 'invite-form', true);
  await form.getByLabel(/^Lineage of this training/).selectOption({ index: 1 });
  await form.getByLabel('Started (year)').fill('2015');
  await press(info, page.getByRole('button', { name: 'Invite your teacher' }));
  await page.waitForURL(/\/dashboard\/teachers\?invited=/);

  // The dashboard speaks of the request, and "Make your profile public" leads to the choice itself.
  await page.goto('/dashboard');
  await expect(seen(page.getByTestId('empty-teachers'))).toContainText('Your request is under My requests');
  await shot(page, info, 'dashboard-asked', true);
  await press(info, page.getByTestId('next-steps').getByRole('link', { name: 'Make your profile public' }));
  await expect(page).toHaveURL(/\/dashboard\/profile#visibility$/);
  await expect(seen(page.getByLabel('Show my profile publicly'))).toBeInViewport();
  await shot(page, info, 'profile-visibility');
});

test('@M22 the plan page leads with the plans, and the settings menu and the way to the dashboard work on a phone too', async ({ page }, info) => {
  await freshAccount(page, { name: 'Demo Plan Reader' });
  await page.goto('/account/plan');
  const headings = await page.getByRole('main').getByRole('heading', { level: 2 }).filter({ visible: true }).allTextContents();
  expect(headings.indexOf('Choose a paid plan')).toBeGreaterThan(-1);
  expect(headings.indexOf('Choose a paid plan')).toBeLessThan(headings.indexOf('Account type'));
  await shot(page, info, 'plan', true);
  const nav = page.getByRole('navigation', { name: 'Settings' });
  const menu = page.getByTestId('settings-menu');
  if (await menu.isVisible()) {
    await press(info, menu.locator('summary'));
    await shot(page, info, 'settings-menu');
  }
  await press(info, nav.getByRole('link', { name: 'Notifications' }));
  await expect(page).toHaveURL(/\/account\/notifications$/);
  await press(info, page.getByTestId('settings-dashboard-link'));
  await expect(page).toHaveURL(/\/dashboard$/);
});

test('@nav a page of the dashboard opens at its top, however far down the last one was left', async ({ page }) => {
  await signInAs(page, 'demo-pro-sifu-8');
  await page.goto('/dashboard');
  await page.evaluate(() => window.scrollTo(0, 600));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
  await seen(page.getByRole('main').getByRole('link', { name: 'Manage your schools' })).click();
  await expect(page).toHaveURL(/\/dashboard\/schools$/);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
});

test('@M07 letters typed before the search is ready are not lost', async ({ page }, info) => {
  // The palette's code arrives late, as on a slow connection.
  let hold = false;
  await page.route('**/_next/static/chunks/*.js', async (route) => {
    if (hold) await new Promise((resolve) => setTimeout(resolve, 700));
    await route.continue();
  });
  await page.goto('/plans');
  await page.waitForLoadState('load');
  hold = true;
  await press(info, page.locator('[data-search-field]'));
  await page.keyboard.type('demo two', { delay: 60 });
  const field = page.getByTestId('search-palette').getByRole('combobox');
  await expect(field).toHaveValue('demo two');
  await page.keyboard.type(' lin');
  await expect(field).toHaveValue('demo two lin');
  await shot(page, info, 'search-early');
});

test('@M07 letters typed right after "Find your teacher" are not lost either', async ({ page }, info) => {
  await freshAccount(page, { name: 'Demo Quick Typist' });
  let hold = false;
  await page.route('**/_next/static/chunks/*.js', async (route) => {
    if (hold) await new Promise((resolve) => setTimeout(resolve, 700));
    await route.continue();
  });
  await page.goto('/dashboard/teachers/new');
  await page.waitForLoadState('load');
  hold = true;
  await press(info, page.getByRole('button', { name: 'Find your teacher' }));
  await page.keyboard.type('demo two', { delay: 60 });
  await expect(page.getByTestId('search-palette').getByRole('combobox')).toHaveValue('demo two');
});

test('@M07 what is typed into the form after choosing a teacher stays in the form', async ({ page }, info) => {
  await freshAccount(page, { name: 'Demo Quick Chooser' });
  await page.goto('/dashboard/teachers/new');
  await page.waitForLoadState('load');
  await press(info, page.getByRole('button', { name: 'Find your teacher' }));
  const palette = page.getByTestId('search-palette');
  await palette.getByRole('combobox').fill('demo two');
  await press(info, palette.getByRole('option').first());
  await expect(palette).toBeHidden();
  const year = page.getByLabel(/^Started/);
  await press(info, year);
  await page.keyboard.type('2018');
  await expect(year).toHaveValue('2018');
});

test('@M06 the panel never covers the person it was opened for by a click', async ({ page }, info) => {
  test.skip(Boolean(info.project.use.isMobile), 'the panel lies over the canvas from 768 px; a phone has a sheet (m06 touch tests)');
  const id = await personIdOf('demo-two-lineages');
  await openExplorer(page, { focus: id });
  // The person farthest to the right that the panel's place would cover.
  const right = await page.locator('.react-flow__node').evaluateAll((nodes) => {
    const boxes = nodes.map((n) => ({ id: n.getAttribute('data-id')!, box: n.getBoundingClientRect() })).filter((n) => n.box.right <= innerWidth && n.box.bottom <= innerHeight - 90 && n.box.top > 150);
    return boxes.sort((a, b) => b.box.right - a.box.right)[0]!.id;
  });
  await nodeOf(page, right).click();
  const panel = page.getByTestId('explorer-panel');
  await expect(panel).toBeVisible();
  await expect(async () => {
    const [node, cover] = [(await nodeOf(page, right).boundingBox())!, (await panel.boundingBox())!];
    expect(node.x + node.width).toBeLessThanOrEqual(cover.x + 1);
  }).toPass({ timeout: 5_000 });
  await shot(page, info, 'explorer-panel');
});
