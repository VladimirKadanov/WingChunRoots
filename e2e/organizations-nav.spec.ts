/**
 * ADR 0051: organizations are one step away. The Organizations item of the menu (the rail from
 * 768 px, the "Orgs" tab on phones) replaces the former "Me" item, whose pages the account menu
 * opens; the palette finds an approved organization by its name; the sitemap lists the list and
 * every approved organization's page. The seeded demo organizations only (`Demo …`, D20). Read-only:
 * desktop and phone projects.
 */

import { expect, test } from '@playwright/test';

import { BASE_URL, closeHelpers, giveOwnAddress, loadTestEnv, signInAs } from './helpers/auth';
import { openPalette, option, searchInput } from './helpers/search';

test.beforeAll(loadTestEnv);
test.afterAll(closeHelpers);

test.beforeEach(async ({ context }) => {
  await giveOwnAddress(context);
});

test('@nav the menu leads to the organizations, which become the current item; no Me item is left', async ({ page }) => {
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Main' });
  const phone = (page.viewportSize()?.width ?? 1280) < 768;
  const item = nav.getByRole('link', { name: phone ? 'Orgs' : 'Organizations', exact: true }).filter({ visible: true });
  await expect(item).toHaveAttribute('href', '/organizations');
  await expect(nav.getByRole('link', { name: 'Me', exact: true }).filter({ visible: true })).toHaveCount(0);
  // Five tabs on phones; the rail adds the Library (owner request 2026-12-27), in this order (the
  // list's links: not the brand link).
  await expect(nav.locator('li > a').filter({ visible: true })).toHaveText(
    phone ? ['Home', 'Lineage', 'Schools', 'Orgs', 'Events'] : ['Home', 'Lineage', 'Schools', 'Organizations', 'Events', 'Library'],
  );

  await item.click();
  await expect(page).toHaveURL(/\/organizations$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Organizations' })).toBeVisible();
  await expect(item).toHaveAttribute('aria-current', 'page');

  // An organization's own page keeps the item current.
  await page.goto('/organizations/demo-federation-north');
  await expect(page.getByRole('heading', { level: 1, name: 'Demo Federation North' })).toBeVisible();
  await expect(item).toHaveAttribute('aria-current', 'page');
});

test('@nav the Library is a rail item on computers and is reached from the home page and the account menu on phones', async ({ page }) => {
  // Owner request 2026-12-27: the phone tab bar has no room for a sixth tab.
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Main' });
  const phone = (page.viewportSize()?.width ?? 1280) < 768;
  const item = nav.getByRole('link', { name: 'Library', exact: true }).filter({ visible: true });
  if (phone) {
    await expect(item).toHaveCount(0);
    await page.getByTestId('home-library').filter({ visible: true }).click();
  } else {
    await expect(item).toHaveAttribute('href', '/library');
    await item.click();
  }
  await expect(page).toHaveURL(/\/library$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
  if (!phone) await expect(item).toHaveAttribute('aria-current', 'page');

  // Signed in, the account menu has it too (on phones the only menu that does).
  await signInAs(page, 'demo-root-a');
  await page.goto('/schools');
  await page.getByTestId('account-menu-trigger').filter({ visible: true }).click();
  await expect(page.getByTestId('account-menu-library').filter({ visible: true })).toHaveAttribute('href', '/library');
});

test('@nav the palette finds an approved organization by its name and opens its page', async ({ page }) => {
  await page.goto('/schools');
  await openPalette(page);
  await searchInput(page).fill('federation north');
  // The organization; since P2-5 its upcoming event can be listed too, after it.
  const hit = option(page, 'Demo Federation North').and(page.locator('[data-kind="organization"]'));
  await expect(hit).toBeVisible();
  await expect(page.getByTestId('search-palette').getByRole('option').first()).toHaveAttribute('data-kind', 'organization');
  await expect(hit).toContainText('Federation');
  await hit.click();
  await expect(page).toHaveURL(/\/organizations\/demo-federation-north$/);
});

test('@nav the sitemap lists the organizations and each approved organization', async ({ request }) => {
  const sitemap = await request.get(`${BASE_URL}/sitemap.xml`);
  expect(sitemap.status()).toBe(200);
  const text = await sitemap.text();
  expect(text).toContain('/organizations</loc>');
  expect(text).toContain('/organizations/demo-federation-north</loc>');
});

test('@nav signed in on a phone, the fifth tab is Me with the unread count, and Organizations is in the account menu (P2-8, ADR 0084)', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 1280) >= 768, 'the phone tabs only');
  await signInAs(page, 'demo-pending');
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Main' });
  const tabs = nav.locator('li > a').filter({ visible: true });
  await expect(tabs).toHaveText([/^Home$/, /^Lineage$/, /^Schools$/, /^Events$/, /^Me/]);
  const me = nav.locator('a[data-nav="me"]').filter({ visible: true });
  await expect(me).toHaveAttribute('href', '/dashboard');
  await me.click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(me).toHaveAttribute('aria-current', 'page');
  // Organizations, one step away in the account menu.
  await page.getByTestId('account-menu-trigger').filter({ visible: true }).first().click();
  await expect(page.getByTestId('account-menu-organizations').filter({ visible: true })).toHaveAttribute('href', '/organizations');
});
