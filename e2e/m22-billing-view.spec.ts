/**
 * Milestone M22: the seeded subscriptions in test mode as they are seen (docs/adr/0025-billing.md;
 * src/fixtures/billing.ts), on the desktop and the phone. demo-premium-student has an active
 * Premium Student subscription that renews a month after it started; demo-free-sifu-5 an earlier
 * Professional Sifu subscription, cancelled and ended, with its payment kept, and is back on Free
 * Sifu. The administrator's list and the page of one subscription with its provider events; /plans
 * with "Choose this plan" and "Test mode, no real charge". axe runs in both themes; on a phone every
 * control is at least 44 px. It only reads (nothing is paid, cancelled or moved), so it runs in the
 * ordinary projects. Fictional (D20).
 */

import { expect, test, type Locator, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';

import { getDb } from '../src/server/db';
import { closeHelpers, giveOwnAddress, loadTestEnv, signInAs } from './helpers/auth';
import { expectNoAxeViolations, switchColorScheme } from './helpers/ui';
import { THEMES } from './routes';

test.beforeAll(loadTestEnv);
test.afterAll(closeHelpers);

test.beforeEach(async ({ context }) => {
  await giveOwnAddress(context);
});

/** Only what is on screen: Next.js keeps earlier routes of the tab in the page, hidden. */
const shown = (locator: Locator) => locator.filter({ visible: true });

async function axeBothThemes(page: Page, label: string) {
  for (const theme of THEMES) {
    await switchColorScheme(page, theme);
    await expectNoAxeViolations(page, `${label} (${theme})`);
  }
}

async function expectTouchTargets(page: Page, selector: string) {
  const boxes = await page.locator(selector).evaluateAll((els) =>
    els.filter((el) => (el as HTMLElement).offsetParent !== null).map((el) => ({ w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height, text: el.textContent ?? '' })),
  );
  expect(boxes.length, selector).toBeGreaterThan(0);
  for (const box of boxes) {
    expect(box.h, `${selector}: ${box.text}`).toBeGreaterThanOrEqual(44);
    expect(box.w, `${selector}: ${box.text}`).toBeGreaterThanOrEqual(44);
  }
}

async function demoSubscriptionOf(email: string): Promise<string> {
  const rows = await getDb().execute<{ id: string }>(sql`
    SELECT s.id::text AS id FROM billing_subscription s JOIN auth_user u ON u.id = s.subject_user_id WHERE u.email = ${email}`);
  expect(rows.rows).toHaveLength(1);
  return rows.rows[0]!.id;
}

test('@M22 the active demo subscription: its state, what happens next and its payment', async ({ page }, testInfo) => {
  await signInAs(page, 'demo-premium-student');
  await page.goto('/account/plan');
  await expect(shown(page.getByTestId('test-mode-banner'))).toContainText('Test mode, no real charge');
  await expect(shown(page.getByTestId('billing-plan'))).toContainText('Premium Student');
  const subscription = shown(page.getByTestId('billing-subscription'));
  await expect(subscription).toHaveAttribute('data-status', 'active');
  await expect(subscription.getByTestId('subscription-status')).toContainText('Active');
  await expect(shown(page.getByTestId('billing-summary'))).toContainText(/Renews on/);
  await expect(subscription.getByRole('button', { name: 'Cancel at the end of the period' })).toBeVisible();
  await expect(shown(page.getByTestId('payment-history'))).toContainText('$4.00');
  await expect(shown(page.getByTestId('payment-history'))).toContainText('Paid (test)');
  // A live subscription: no offer to buy another.
  await expect(page.getByTestId('offer-premium_student')).toHaveCount(0);
  await axeBothThemes(page, '/account/plan (active)');
  if (testInfo.project.name.startsWith('mobile')) await expectTouchTargets(page, '[data-testid="billing-subscription"] button');

  // One plan page (role replay 2026-11-25, P2-13): the account type, the plan in effect and the
  // subscription are on the same page, with no link to a second billing page; the old address
  // lands here with its query.
  await expect(page).toHaveURL(/\/account\/plan$/);
  await expect(shown(page.getByTestId('settings-plan'))).toContainText('Premium Student');
  await expect(shown(page.getByRole('heading', { level: 2, name: 'Account type' }))).toBeVisible();
  await expect(page.locator('main a[href^="/dashboard/billing"]')).toHaveCount(0);
  await page.goto('/dashboard/billing?plan=premium_student');
  await expect(page).toHaveURL(/\/account\/plan\?plan=premium_student$/);
  await expect(shown(page.getByTestId('billing-subscription'))).toHaveAttribute('data-status', 'active');
});

test('@M22 the ended demo subscription keeps its records; the account is back on its free plan', async ({ page }) => {
  await signInAs(page, 'demo-free-sifu-5');
  await page.goto('/account/plan');
  await expect(shown(page.getByTestId('billing-plan'))).toContainText('Free Sifu');
  await expect(page.getByTestId('billing-subscription')).toHaveCount(0);
  const earlier = shown(page.getByTestId('earlier-subscription'));
  await expect(earlier).toHaveCount(1);
  await expect(earlier).toContainText('Professional Sifu');
  await expect(earlier.getByTestId('subscription-status')).toContainText('Ended');
  await expect(shown(page.getByTestId('payment-history'))).toContainText('$19.00');
  await expect(shown(page.getByTestId('offer-pro_sifu'))).toBeVisible();
  await axeBothThemes(page, '/account/plan (ended)');
  await expect(page.getByTestId('settings-plan')).toContainText('Free Sifu');
});

test('@M22 /plans offers the paid plans that exist now, in test mode', async ({ page }) => {
  await page.goto('/plans');
  for (const code of ['premium_student', 'pro_sifu']) {
    await expect(shown(page.getByTestId(`choose-${code}`))).toHaveAttribute('href', `/account/plan?plan=${code}`);
  }
  // The planned Federation is not for sale.
  await expect(page.getByTestId('choose-federation')).toHaveCount(0);
  // Without a session, the billing page asks to sign in and comes back.
  await shown(page.getByTestId('choose-pro_sifu')).click();
  await page.waitForURL(/\/sign-in\?next=/);
  expect(new URL(page.url()).searchParams.get('next')).toMatch(/^\/account\/plan/);
});

test('@M22 the administrator sees every subscription and its provider events, read-only', async ({ page }, testInfo) => {
  await signInAs(page, 'admin');
  await page.goto('/admin');
  await expect(shown(page.getByTestId('admin-billing-link'))).toHaveAttribute('href', '/admin/billing');
  await page.goto('/admin/billing');
  await expect(shown(page.getByRole('link', { name: 'Premium Student · demo-premium-student@example.test' }))).toBeVisible();
  await expect(shown(page.getByRole('link', { name: 'Professional Sifu · demo-free-sifu-5@example.test' }))).toBeVisible();
  await axeBothThemes(page, '/admin/billing');
  if (testInfo.project.name.startsWith('mobile')) await expectTouchTargets(page, '[data-testid="admin-billing-filter"] a');
  await page.goto('/admin/billing?status=canceled');
  await expect(shown(page.getByRole('link', { name: 'Professional Sifu · demo-free-sifu-5@example.test' }))).toBeVisible();
  await expect(page.getByRole('link', { name: 'Premium Student · demo-premium-student@example.test' })).toHaveCount(0);

  await page.goto(`/admin/billing/${await demoSubscriptionOf('demo-free-sifu-5@example.test')}`);
  const events = shown(page.getByTestId('admin-billing-events'));
  for (const type of ['invoice.paid', 'subscription.created', 'subscription.updated', 'subscription.deleted']) await expect(events).toContainText(type);
  // An ended subscription has no test clock.
  await expect(page.getByTestId('test-clock')).toHaveCount(0);
  await axeBothThemes(page, '/admin/billing/[id] (ended)');

  await page.goto(`/admin/billing/${await demoSubscriptionOf('demo-premium-student@example.test')}`);
  await expect(shown(page.getByTestId('test-clock')).getByRole('button', { name: 'Move to the end of the period' })).toBeVisible();
  await axeBothThemes(page, '/admin/billing/[id] (active)');
});

test('@M22 a member never reaches the administrator pages of billing', async ({ page }) => {
  await signInAs(page, 'demo-premium-student');
  await page.goto('/admin/billing');
  await expect(shown(page.getByText('Not available'))).toBeVisible();
  await expect(page.getByTestId('admin-billing')).toHaveCount(0);
});

test('@M22 a Student who chose Professional Sifu on /plans sees it first, and one switch shows its monthly and yearly offers', async ({ page }) => {
  // Tester feedback 2026-12-04 (ADR 0091): the student plans alone came up, with the way to Sifu below them.
  await signInAs(page, 'new');
  await page.goto('/account/plan?plan=pro_sifu');
  const other = shown(page.getByTestId('other-type'));
  await expect(other).toContainText('Professional Sifu');
  await expect(other).toContainText('$19 a month or $190 a year (two months free)');
  await axeBothThemes(page, '/account/plan?plan=pro_sifu (Student)');
  await other.getByRole('button', { name: 'Switch to a Sifu account' }).click();
  await expect(shown(page.getByTestId('offer-pro_sifu'))).toBeVisible();
  await expect(shown(page.getByTestId('offer-pro_sifu-year'))).toContainText('$190.00 a year');
  await expect(shown(page.getByTestId('offer-pro_sifu-year'))).toContainText('Two months free compared with paying monthly.');
  await expect(page.getByTestId('other-type')).toHaveCount(0);
  await expect(shown(page.getByTestId('settings-plan'))).toContainText('Free Sifu');
});
